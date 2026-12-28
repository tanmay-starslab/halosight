//! Lossless binary transport for the large float arrays in spectrum and map responses.
//!
//! Chosen by `Accept: application/x-cgs-bin`; every other client gets the JSON it gets today.
//!
//! Layout (all little-endian):
//! - `CGSBIN01` (8 bytes), then `u32` header length `H`.
//! - `H` bytes of JSON, padded with spaces so the data section starts on an 8-byte boundary.
//! - The data section.
//!
//! The header is the JSON response. Each array of 16 or more elements that are all floats or
//! `null` (at least one float) is replaced by `{"$cgsbin": [dtype, byte_offset, len]}`, which
//! points into the data section. `dtype` is `"f32"` when every value is exactly representable in
//! f32, otherwise `"f64"`. JSON cannot carry NaN (serde_json writes non-finite floats as `null`),
//! so a NaN in a block always means `null`. Integer arrays and short arrays stay in the header.
//!
//! Decoding gives back the exact `serde_json::Value` of the payload, bit for bit. For f64 fields
//! that is also what a correctly rounded JSON parser reads. For f32 fields (map pixels) JSON text
//! holds the shortest f32 decimal, which parses to a nearby double; binary holds the exact f32
//! widened to f64. Both round to the same f32, so neither loses information, but the doubles a
//! JSON client and a binary client see for an f32 field can differ below f32 precision.
//!
//! The routes that take map pixels (`/api/regions/stats`, `/api/regions/contours`,
//! `/api/export/fits-2d`) read the same frame as a request body, see [`MapBody`].

use axum::body::{Body, Bytes};
use axum::extract::{FromRequest, Request};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::de::DeserializeOwned;
use serde::ser::{
    self, Serialize, SerializeMap, SerializeSeq, SerializeStruct, SerializeStructVariant,
    SerializeTuple, SerializeTupleStruct, SerializeTupleVariant, Serializer,
};
use std::fmt;
use std::io::Write;

pub(crate) const MIME: &str = "application/x-cgs-bin";
const MAGIC: &[u8; 8] = b"CGSBIN01";
const MAGIC_PREFIX: &[u8; 6] = b"CGSBIN";
const HEADER_PREFIX_LEN: usize = 12;
const MIN_LEN: usize = 16;
const KEY: &str = "$cgsbin";
const MAX_DECODE_DEPTH: usize = 64;
const MAX_DECODE_ELEMENTS: usize = 64 * 1024 * 1024;
/// A request header holds settings, never pixels.
const MAX_REQUEST_HEAD_BYTES: usize = 1024 * 1024;

#[derive(Debug)]
pub(crate) struct EncodeError(String);

impl fmt::Display for EncodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for EncodeError {}

impl ser::Error for EncodeError {
    fn custom<T: fmt::Display>(msg: T) -> Self {
        Self(msg.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DecodeError(String);

impl fmt::Display for DecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for DecodeError {}

fn is_valid_nonzero_qvalue(raw: &str) -> bool {
    let s = raw.trim();
    match s.as_bytes() {
        [b'0', b'.', rest @ ..] if (1..=3).contains(&rest.len()) => {
            rest.iter().all(u8::is_ascii_digit) && rest.iter().any(|&b| b != b'0')
        }
        [b'1'] => true,
        [b'1', b'.', rest @ ..] if rest.len() <= 3 => rest.iter().all(|&b| b == b'0'),
        _ => false,
    }
}

pub(crate) fn wants_binary(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(','))
        .any(|m| {
            let mut parts = m.split(';');
            parts.next().unwrap_or("").trim().eq_ignore_ascii_case(MIME)
                // RFC 9110 §12.4.2: qvalue = ("0" [ "." 0*3DIGIT ]) / ("1" [ "." 0*3("0") ]).
                && !parts.any(|p| {
                    p.split_once('=').is_some_and(|(k, v)| {
                        k.trim().eq_ignore_ascii_case("q") && !is_valid_nonzero_qvalue(v)
                    })
                })
        })
}

/// `Json(payload)` unless the client asked for [`MIME`].
pub(crate) fn respond<T: Serialize>(headers: &HeaderMap, payload: T) -> Response {
    let mut resp = if wants_binary(headers) {
        match encode(&payload) {
            Ok(bytes) => (
                [(header::CONTENT_TYPE, HeaderValue::from_static(MIME))],
                bytes,
            )
                .into_response(),
            Err(_) => Json(payload).into_response(),
        }
    } else {
        Json(payload).into_response()
    };
    resp.headers_mut()
        .append(header::VARY, HeaderValue::from_static("accept"));
    resp
}

/// Stream `payload` directly into the `CGSBIN01` frame without building an intermediate
/// `serde_json::Value` tree. Long sequences of floats (and `null`/non-finite values) are
/// written straight into the raw data section as little-endian `f32` or `f64` blocks.
pub(crate) fn encode<T: Serialize + ?Sized>(payload: &T) -> Result<Vec<u8>, EncodeError> {
    let mut state = EncoderState {
        head: Vec::with_capacity(4096),
        data: Vec::new(),
    };
    payload.serialize(BinarySerializer { state: &mut state })?;
    while !HEADER_PREFIX_LEN
        .checked_add(state.head.len())
        .ok_or_else(|| EncodeError("binary payload header length overflow".into()))?
        .is_multiple_of(8)
    {
        state.head.push(b' ');
    }
    let head_len = u32::try_from(state.head.len())
        .map_err(|_| EncodeError("binary payload header exceeds u32::MAX bytes".into()))?;
    let total_len = HEADER_PREFIX_LEN
        .checked_add(state.head.len())
        .and_then(|n| n.checked_add(state.data.len()))
        .ok_or_else(|| EncodeError("binary payload size overflow".into()))?;
    let mut out = Vec::new();
    out.try_reserve_exact(total_len)
        .map_err(|_| EncodeError("binary payload allocation failed".into()))?;
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&head_len.to_le_bytes());
    out.extend_from_slice(&state.head);
    out.extend_from_slice(&state.data);
    Ok(out)
}

/// Decode and strictly validate a `CGSBIN01` frame back into a `serde_json::Value`.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn decode_checked(buf: &[u8]) -> Result<serde_json::Value, DecodeError> {
    decode_checked_with_limits(buf, MAX_DECODE_DEPTH, MAX_DECODE_ELEMENTS)
}

fn decode_checked_with_limits(
    buf: &[u8],
    max_depth: usize,
    max_elements: usize,
) -> Result<serde_json::Value, DecodeError> {
    let (mut value, data) = split_frame(buf, usize::MAX)?;
    let mut total_elements = 0usize;
    walk_decode(
        &mut value,
        data,
        0,
        max_depth,
        max_elements,
        &mut total_elements,
    )?;
    Ok(value)
}

/// Check the frame of a `CGSBIN01` payload and return its JSON header and its data section.
fn split_frame(buf: &[u8], max_head: usize) -> Result<(serde_json::Value, &[u8]), DecodeError> {
    if buf.len() < HEADER_PREFIX_LEN {
        return Err(DecodeError(format!(
            "truncated header: expected at least {HEADER_PREFIX_LEN} bytes, got {}",
            buf.len()
        )));
    }
    let magic = &buf[..8];
    if magic != MAGIC {
        if &magic[..6] == MAGIC_PREFIX {
            let ver = String::from_utf8_lossy(&magic[6..8]);
            return Err(DecodeError(format!(
                "unsupported CGSBIN version: {ver:?}"
            )));
        }
        return Err(DecodeError("invalid CGSBIN magic header".into()));
    }
    let head_len = u32::from_le_bytes([buf[8], buf[9], buf[10], buf[11]]) as usize;
    if head_len > max_head {
        return Err(DecodeError(format!(
            "header of {head_len} bytes exceeds the limit of {max_head}"
        )));
    }
    let head_end = HEADER_PREFIX_LEN
        .checked_add(head_len)
        .ok_or_else(|| DecodeError("header length overflow".into()))?;
    if head_end > buf.len() {
        return Err(DecodeError(format!(
            "truncated header payload: need {head_end} bytes, got {}",
            buf.len()
        )));
    }
    if !head_end.is_multiple_of(8) {
        return Err(DecodeError(format!(
            "header end offset {head_end} is not 8-byte aligned"
        )));
    }
    let value: serde_json::Value = serde_json::from_slice(&buf[HEADER_PREFIX_LEN..head_end])
        .map_err(|e| DecodeError(format!("invalid header JSON: {e}")))?;
    Ok((value, &buf[head_end..]))
}

fn walk_decode(
    v: &mut serde_json::Value,
    data: &[u8],
    depth: usize,
    max_depth: usize,
    max_elements: usize,
    total_elements: &mut usize,
) -> Result<(), DecodeError> {
    if depth > max_depth {
        return Err(DecodeError(format!(
            "payload nesting depth exceeds limit {max_depth}"
        )));
    }
    if let Some(map) = v.as_object() {
        if let Some(ref_val) = map.get(KEY) {
            if map.len() != 1 {
                return Err(DecodeError(
                    "$cgsbin reference object must not contain extra keys".into(),
                ));
            }
            let (width, slice) = resolve_block(ref_val, data)?;
            let len = slice.len() / width;
            let next_total = total_elements
                .checked_add(len)
                .ok_or_else(|| DecodeError("decoded element count overflow".into()))?;
            if next_total > max_elements {
                return Err(DecodeError(format!(
                    "decoded element count {next_total} exceeds limit {max_elements}"
                )));
            }
            *total_elements = next_total;

            let mut out = Vec::new();
            out.try_reserve_exact(len)
                .map_err(|_| DecodeError("allocation failed while decoding $cgsbin block".into()))?;
            for i in 0..len {
                let f = read_float(slice, width, i);
                if f.is_finite() {
                    out.push(
                        serde_json::Number::from_f64(f)
                            .map_or(serde_json::Value::Null, serde_json::Value::Number),
                    );
                } else {
                    out.push(serde_json::Value::Null);
                }
            }
            *v = serde_json::Value::Array(out);
            return Ok(());
        }
    }
    match v {
        serde_json::Value::Array(arr) => {
            for item in arr {
                walk_decode(item, data, depth + 1, max_depth, max_elements, total_elements)?;
            }
        }
        serde_json::Value::Object(map) => {
            for val in map.values_mut() {
                walk_decode(val, data, depth + 1, max_depth, max_elements, total_elements)?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// Element width in bytes and raw bytes of the block a `[dtype, byte_offset, len]` reference names.
fn resolve_block<'a>(
    ref_val: &serde_json::Value,
    data: &'a [u8],
) -> Result<(usize, &'a [u8]), DecodeError> {
    let arr = ref_val
        .as_array()
        .ok_or_else(|| DecodeError("$cgsbin reference must be a 3-element array".into()))?;
    if arr.len() != 3 {
        return Err(DecodeError(format!(
            "$cgsbin reference must have 3 elements, got {}",
            arr.len()
        )));
    }
    let dt = arr[0]
        .as_str()
        .ok_or_else(|| DecodeError("$cgsbin dtype must be a string".into()))?;
    let width = match dt {
        "f32" => 4usize,
        "f64" => 8usize,
        other => {
            return Err(DecodeError(format!(
                "unsupported $cgsbin dtype: {other:?}"
            )));
        }
    };
    let off_u64 = arr[1]
        .as_u64()
        .ok_or_else(|| DecodeError("$cgsbin offset must be a non-negative integer".into()))?;
    let len_u64 = arr[2]
        .as_u64()
        .ok_or_else(|| DecodeError("$cgsbin length must be a non-negative integer".into()))?;
    let off = usize::try_from(off_u64)
        .map_err(|_| DecodeError("$cgsbin offset exceeds usize".into()))?;
    let len = usize::try_from(len_u64)
        .map_err(|_| DecodeError("$cgsbin length exceeds usize".into()))?;
    if !off.is_multiple_of(width) {
        return Err(DecodeError(format!(
            "$cgsbin offset {off} is not aligned to {width} bytes"
        )));
    }
    let byte_len = len
        .checked_mul(width)
        .ok_or_else(|| DecodeError("$cgsbin block byte length overflow".into()))?;
    let end = off
        .checked_add(byte_len)
        .ok_or_else(|| DecodeError("$cgsbin block end offset overflow".into()))?;
    let slice = data.get(off..end).ok_or_else(|| {
        DecodeError(format!(
            "$cgsbin block out of bounds: {off}..{end} > {}",
            data.len()
        ))
    })?;
    Ok((width, slice))
}

/// Value `i` of a block, widened to f64.
#[inline]
fn read_float(block: &[u8], width: usize, i: usize) -> f64 {
    let b = &block[i * width..(i + 1) * width];
    if width == 4 {
        f64::from(f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    } else {
        f64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]])
    }
}

/// Map pixels sent as a raw block, read in place. NaN means no value.
pub struct FloatBlock {
    bytes: Bytes,
    width: usize,
}

impl FloatBlock {
    pub(crate) fn len(&self) -> usize {
        self.bytes.len() / self.width
    }

    #[inline]
    pub(crate) fn get(&self, i: usize) -> f64 {
        read_float(&self.bytes, self.width, i)
    }
}

/// Request body of a route that takes map pixels: plain JSON, or a `CGSBIN01` frame (content type
/// [`MIME`]) whose JSON header is the same request with its pixel array as one float block.
/// JSON needs about 19 bytes per pixel, so a 4096 px map does not fit in any sensible body limit.
/// JSON also grows many times over when it is parsed, so it has its own limit, `MAX_JSON` bytes.
pub struct MapBody<T, const MAX_JSON: usize>(pub T, pub Option<FloatBlock>);

impl<S: Send + Sync, T: DeserializeOwned, const MAX_JSON: usize> FromRequest<S>
    for MapBody<T, MAX_JSON>
{
    type Rejection = Response;

    async fn from_request(req: Request, state: &S) -> Result<Self, Response> {
        let binary = req
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(MIME.as_bytes()));
        if !binary {
            let req = req.map(|body| Body::new(http_body_util::Limited::new(body, MAX_JSON)));
            let Json(value) = Json::<T>::from_request(req, state)
                .await
                .map_err(IntoResponse::into_response)?;
            return Ok(Self(value, None));
        }
        let body = Bytes::from_request(req, state)
            .await
            .map_err(IntoResponse::into_response)?;
        let (value, block) = decode_map_request(&body).map_err(|e| {
            // The text can quote the request, so it is cut.
            let msg: String = format!("Invalid binary request: {e}").chars().take(300).collect();
            let msg = serde_json::json!({ "error": msg });
            (StatusCode::BAD_REQUEST, Json(msg)).into_response()
        })?;
        Ok(Self(value, Some(block)))
    }
}

fn decode_map_request<T: DeserializeOwned>(body: &Bytes) -> Result<(T, FloatBlock), DecodeError> {
    let (mut head, data) = split_frame(body, MAX_REQUEST_HEAD_BYTES)?;
    let fields = head
        .as_object_mut()
        .ok_or_else(|| DecodeError("header must be a JSON object".into()))?;
    let key = fields
        .iter()
        .find(|(_, v)| v.get(KEY).is_some())
        .map(|(k, _)| k.clone())
        .ok_or_else(|| DecodeError("no float block in the header".into()))?;
    let reference = fields.remove(&key).unwrap_or_default();
    let (width, slice) = resolve_block(&reference[KEY], data)?;
    let block = FloatBlock {
        bytes: body.slice_ref(slice),
        width,
    };
    let value = serde_json::from_value(head)
        .map_err(|e| DecodeError(format!("invalid request: {e}")))?;
    Ok((value, block))
}

struct EncoderState {
    head: Vec<u8>,
    data: Vec<u8>,
}

#[inline]
fn write_json<T: Serialize + ?Sized>(head: &mut Vec<u8>, value: &T) -> Result<(), EncodeError> {
    serde_json::to_writer(head, value).map_err(|e| EncodeError(e.to_string()))
}

struct BinarySerializer<'a> {
    state: &'a mut EncoderState,
}

impl<'a> Serializer for BinarySerializer<'a> {
    type Ok = ();
    type Error = EncodeError;

    type SerializeSeq = SeqSerializer<'a>;
    type SerializeTuple = SeqSerializer<'a>;
    type SerializeTupleStruct = SeqSerializer<'a>;
    type SerializeTupleVariant = TupleVariantSerializer<'a>;
    type SerializeMap = MapSerializer<'a>;
    type SerializeStruct = StructSerializer<'a>;
    type SerializeStructVariant = StructVariantSerializer<'a>;

    fn serialize_bool(self, v: bool) -> Result<(), EncodeError> {
        self.state
            .head
            .extend_from_slice(if v { b"true" } else { b"false" });
        Ok(())
    }

    fn serialize_i8(self, v: i8) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_i16(self, v: i16) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_i32(self, v: i32) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_i64(self, v: i64) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_i128(self, v: i128) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }

    fn serialize_u8(self, v: u8) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_u16(self, v: u16) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_u32(self, v: u32) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_u64(self, v: u64) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_u128(self, v: u128) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }

    fn serialize_f32(self, v: f32) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_f64(self, v: f64) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }

    fn serialize_char(self, v: char) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, &v)
    }
    fn serialize_str(self, v: &str) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, v)
    }
    fn serialize_bytes(self, v: &[u8]) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, v)
    }

    fn serialize_none(self) -> Result<(), EncodeError> {
        self.state.head.extend_from_slice(b"null");
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<(), EncodeError> {
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), EncodeError> {
        self.state.head.extend_from_slice(b"null");
        Ok(())
    }
    fn serialize_unit_struct(self, _name: &'static str) -> Result<(), EncodeError> {
        self.state.head.extend_from_slice(b"null");
        Ok(())
    }
    fn serialize_unit_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        variant: &'static str,
    ) -> Result<(), EncodeError> {
        write_json(&mut self.state.head, variant)
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        value: &T,
    ) -> Result<(), EncodeError> {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        _variant_index: u32,
        variant: &'static str,
        value: &T,
    ) -> Result<(), EncodeError> {
        self.state.head.push(b'{');
        write_json(&mut self.state.head, variant)?;
        self.state.head.push(b':');
        value.serialize(BinarySerializer { state: self.state })?;
        self.state.head.push(b'}');
        Ok(())
    }

    fn serialize_seq(self, len: Option<usize>) -> Result<Self::SerializeSeq, EncodeError> {
        Ok(SeqSerializer::new(self.state, len))
    }
    fn serialize_tuple(self, len: usize) -> Result<Self::SerializeTuple, EncodeError> {
        Ok(SeqSerializer::new(self.state, Some(len)))
    }
    fn serialize_tuple_struct(
        self,
        _name: &'static str,
        len: usize,
    ) -> Result<Self::SerializeTupleStruct, EncodeError> {
        Ok(SeqSerializer::new(self.state, Some(len)))
    }
    fn serialize_tuple_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        variant: &'static str,
        len: usize,
    ) -> Result<Self::SerializeTupleVariant, EncodeError> {
        self.state.head.push(b'{');
        write_json(&mut self.state.head, variant)?;
        self.state.head.push(b':');
        Ok(TupleVariantSerializer {
            inner: SeqSerializer::new(self.state, Some(len)),
        })
    }

    fn serialize_map(self, _len: Option<usize>) -> Result<Self::SerializeMap, EncodeError> {
        self.state.head.push(b'{');
        Ok(MapSerializer {
            state: self.state,
            first: true,
        })
    }
    fn serialize_struct(
        self,
        _name: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeStruct, EncodeError> {
        self.state.head.push(b'{');
        Ok(StructSerializer {
            state: self.state,
            first: true,
        })
    }
    fn serialize_struct_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        variant: &'static str,
        _len: usize,
    ) -> Result<Self::SerializeStructVariant, EncodeError> {
        self.state.head.push(b'{');
        write_json(&mut self.state.head, variant)?;
        self.state.head.extend_from_slice(b":{");
        Ok(StructVariantSerializer {
            state: self.state,
            first: true,
        })
    }
}

/// Probe a single sequence element to see if it is a float (`f32`/`f64`) or `null` (`None`/`()`).
/// Any non-float/non-null element returns `Err(ProbeError::NotFloat)` without touching output.
enum Probed {
    F32(f32),
    F64(f64),
    Null,
}

#[derive(Debug)]
enum ProbeError {
    NotFloat,
    Custom(String),
}

impl fmt::Display for ProbeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFloat => f.write_str("not a float"),
            Self::Custom(s) => f.write_str(s),
        }
    }
}

impl std::error::Error for ProbeError {}

impl ser::Error for ProbeError {
    fn custom<T: fmt::Display>(msg: T) -> Self {
        Self::Custom(msg.to_string())
    }
}

struct ElemProbe;

impl Serializer for ElemProbe {
    type Ok = Probed;
    type Error = ProbeError;

    type SerializeSeq = ser::Impossible<Probed, ProbeError>;
    type SerializeTuple = ser::Impossible<Probed, ProbeError>;
    type SerializeTupleStruct = ser::Impossible<Probed, ProbeError>;
    type SerializeTupleVariant = ser::Impossible<Probed, ProbeError>;
    type SerializeMap = ser::Impossible<Probed, ProbeError>;
    type SerializeStruct = ser::Impossible<Probed, ProbeError>;
    type SerializeStructVariant = ser::Impossible<Probed, ProbeError>;

    fn serialize_f32(self, v: f32) -> Result<Probed, ProbeError> {
        Ok(if v.is_finite() {
            Probed::F32(v)
        } else {
            Probed::Null
        })
    }
    fn serialize_f64(self, v: f64) -> Result<Probed, ProbeError> {
        Ok(if v.is_finite() {
            Probed::F64(v)
        } else {
            Probed::Null
        })
    }
    fn serialize_none(self) -> Result<Probed, ProbeError> {
        Ok(Probed::Null)
    }
    fn serialize_unit(self) -> Result<Probed, ProbeError> {
        Ok(Probed::Null)
    }
    fn serialize_unit_struct(self, _name: &'static str) -> Result<Probed, ProbeError> {
        Ok(Probed::Null)
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<Probed, ProbeError> {
        value.serialize(self)
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        value: &T,
    ) -> Result<Probed, ProbeError> {
        value.serialize(self)
    }

    fn serialize_bool(self, _: bool) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_i8(self, _: i8) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_i16(self, _: i16) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_i32(self, _: i32) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_i64(self, _: i64) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_i128(self, _: i128) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_u8(self, _: u8) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_u16(self, _: u16) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_u32(self, _: u32) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_u64(self, _: u64) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_u128(self, _: u128) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_char(self, _: char) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_str(self, _: &str) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_bytes(self, _: &[u8]) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, _: &'static str) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: &T,
    ) -> Result<Probed, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<Self::SerializeSeq, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_tuple(self, _: usize) -> Result<Self::SerializeTuple, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeTupleStruct, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_tuple_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeTupleVariant, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeStruct, ProbeError> {
        Err(ProbeError::NotFloat)
    }
    fn serialize_struct_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeStructVariant, ProbeError> {
        Err(ProbeError::NotFloat)
    }
}

enum SeqMode {
    Json { count: usize },
    PendingF32 {
        data_start: usize,
        count: usize,
        any_float: bool,
    },
    PendingF64 {
        data_start: usize,
        count: usize,
        any_float: bool,
    },
}

struct SeqSerializer<'a> {
    state: &'a mut EncoderState,
    mode: SeqMode,
}

impl<'a> SeqSerializer<'a> {
    fn new(state: &'a mut EncoderState, len: Option<usize>) -> Self {
        if len.is_some_and(|n| n < MIN_LEN) {
            state.head.push(b'[');
            Self {
                state,
                mode: SeqMode::Json { count: 0 },
            }
        } else {
            let data_start = state.data.len();
            if let Some(n) = len {
                // Speculatively reserve for f32 blocks (capped to avoid over-reserving on struct vecs).
                let _ = state.data.try_reserve(n.min(1 << 20) * 4);
            }
            Self {
                state,
                mode: SeqMode::PendingF32 {
                    data_start,
                    count: 0,
                    any_float: false,
                },
            }
        }
    }

    fn upgrade_f32_to_f64(
        &mut self,
        data_start: usize,
        count: usize,
        any_float: bool,
    ) -> Result<(), EncodeError> {
        let new_bytes = count
            .checked_mul(8)
            .ok_or_else(|| EncodeError("binary sequence byte length overflow".into()))?;
        let new_len = data_start
            .checked_add(new_bytes)
            .ok_or_else(|| EncodeError("binary sequence offset overflow".into()))?;
        self.state
            .data
            .try_reserve(new_len.saturating_sub(self.state.data.len()))
            .map_err(|_| EncodeError("binary sequence allocation failed".into()))?;
        self.state.data.resize(new_len, 0);
        for i in (0..count).rev() {
            let src = data_start
                .checked_add(
                    i.checked_mul(4)
                        .ok_or_else(|| EncodeError("binary f32 offset overflow".into()))?,
                )
                .ok_or_else(|| EncodeError("binary f32 offset overflow".into()))?;
            let src_end = src
                .checked_add(4)
                .ok_or_else(|| EncodeError("binary f32 offset overflow".into()))?;
            let src_bytes = self
                .state
                .data
                .get(src..src_end)
                .ok_or_else(|| EncodeError("binary f32 source slice out of bounds".into()))?;
            let f = f32::from_le_bytes([src_bytes[0], src_bytes[1], src_bytes[2], src_bytes[3]]);
            let dst = data_start
                .checked_add(
                    i.checked_mul(8)
                        .ok_or_else(|| EncodeError("binary f64 offset overflow".into()))?,
                )
                .ok_or_else(|| EncodeError("binary f64 offset overflow".into()))?;
            let dst_end = dst
                .checked_add(8)
                .ok_or_else(|| EncodeError("binary f64 offset overflow".into()))?;
            let dst_bytes = self
                .state
                .data
                .get_mut(dst..dst_end)
                .ok_or_else(|| EncodeError("binary f64 destination slice out of bounds".into()))?;
            dst_bytes.copy_from_slice(&f64::from(f).to_le_bytes());
        }
        self.mode = SeqMode::PendingF64 {
            data_start,
            count,
            any_float,
        };
        Ok(())
    }

    fn rewind_to_json(&mut self) -> Result<usize, EncodeError> {
        self.state.head.push(b'[');
        match self.mode {
            SeqMode::PendingF32 {
                data_start, count, ..
            } => {
                for i in 0..count {
                    if i > 0 {
                        self.state.head.push(b',');
                    }
                    let off = data_start
                        .checked_add(
                            i.checked_mul(4)
                                .ok_or_else(|| EncodeError("binary rewind offset overflow".into()))?,
                        )
                        .ok_or_else(|| EncodeError("binary rewind offset overflow".into()))?;
                    let end = off
                        .checked_add(4)
                        .ok_or_else(|| EncodeError("binary rewind offset overflow".into()))?;
                    let slice = self
                        .state
                        .data
                        .get(off..end)
                        .ok_or_else(|| EncodeError("binary rewind slice out of bounds".into()))?;
                    let f = f32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]);
                    if !f.is_finite() {
                        self.state.head.extend_from_slice(b"null");
                    } else {
                        write_json(&mut self.state.head, &f64::from(f))?;
                    }
                }
                self.state.data.truncate(data_start);
                self.mode = SeqMode::Json { count };
                Ok(count)
            }
            SeqMode::PendingF64 {
                data_start, count, ..
            } => {
                for i in 0..count {
                    if i > 0 {
                        self.state.head.push(b',');
                    }
                    let off = data_start
                        .checked_add(
                            i.checked_mul(8)
                                .ok_or_else(|| EncodeError("binary rewind offset overflow".into()))?,
                        )
                        .ok_or_else(|| EncodeError("binary rewind offset overflow".into()))?;
                    let end = off
                        .checked_add(8)
                        .ok_or_else(|| EncodeError("binary rewind offset overflow".into()))?;
                    let slice = self
                        .state
                        .data
                        .get(off..end)
                        .ok_or_else(|| EncodeError("binary rewind slice out of bounds".into()))?;
                    let f = f64::from_le_bytes([
                        slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6],
                        slice[7],
                    ]);
                    if !f.is_finite() {
                        self.state.head.extend_from_slice(b"null");
                    } else {
                        write_json(&mut self.state.head, &f)?;
                    }
                }
                self.state.data.truncate(data_start);
                self.mode = SeqMode::Json { count };
                Ok(count)
            }
            SeqMode::Json { count } => Ok(count),
        }
    }

    fn push_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        match self.mode {
            SeqMode::Json { ref mut count } => {
                if *count > 0 {
                    self.state.head.push(b',');
                }
                *count = count
                    .checked_add(1)
                    .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                value.serialize(BinarySerializer { state: self.state })
            }
            SeqMode::PendingF32 {
                data_start,
                count,
                any_float,
            } => match value.serialize(ElemProbe) {
                Ok(Probed::F32(v)) => {
                    let next_count = count
                        .checked_add(1)
                        .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                    self.state.data.extend_from_slice(&v.to_le_bytes());
                    self.mode = SeqMode::PendingF32 {
                        data_start,
                        count: next_count,
                        any_float: true,
                    };
                    Ok(())
                }
                Ok(Probed::F64(v)) => {
                    let next_count = count
                        .checked_add(1)
                        .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                    let v32 = v as f32;
                    if f64::from(v32) == v {
                        self.state.data.extend_from_slice(&v32.to_le_bytes());
                        self.mode = SeqMode::PendingF32 {
                            data_start,
                            count: next_count,
                            any_float: true,
                        };
                    } else {
                        self.upgrade_f32_to_f64(data_start, count, any_float)?;
                        self.state.data.extend_from_slice(&v.to_le_bytes());
                        self.mode = SeqMode::PendingF64 {
                            data_start,
                            count: next_count,
                            any_float: true,
                        };
                    }
                    Ok(())
                }
                Ok(Probed::Null) => {
                    let next_count = count
                        .checked_add(1)
                        .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                    self.state.data.extend_from_slice(&f32::NAN.to_le_bytes());
                    self.mode = SeqMode::PendingF32 {
                        data_start,
                        count: next_count,
                        any_float,
                    };
                    Ok(())
                }
                Err(ProbeError::NotFloat) => {
                    let prev = self.rewind_to_json()?;
                    let next_count = prev
                        .checked_add(1)
                        .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                    if prev > 0 {
                        self.state.head.push(b',');
                    }
                    self.mode = SeqMode::Json { count: next_count };
                    value.serialize(BinarySerializer { state: self.state })
                }
                Err(ProbeError::Custom(msg)) => Err(EncodeError(msg)),
            },
            SeqMode::PendingF64 {
                data_start,
                count,
                any_float,
            } => match value.serialize(ElemProbe) {
                Ok(Probed::F32(v)) => {
                    let next_count = count
                        .checked_add(1)
                        .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                    self.state
                        .data
                        .extend_from_slice(&f64::from(v).to_le_bytes());
                    self.mode = SeqMode::PendingF64 {
                        data_start,
                        count: next_count,
                        any_float: true,
                    };
                    Ok(())
                }
                Ok(Probed::F64(v)) => {
                    let next_count = count
                        .checked_add(1)
                        .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                    self.state.data.extend_from_slice(&v.to_le_bytes());
                    self.mode = SeqMode::PendingF64 {
                        data_start,
                        count: next_count,
                        any_float: true,
                    };
                    Ok(())
                }
                Ok(Probed::Null) => {
                    let next_count = count
                        .checked_add(1)
                        .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                    self.state.data.extend_from_slice(&f64::NAN.to_le_bytes());
                    self.mode = SeqMode::PendingF64 {
                        data_start,
                        count: next_count,
                        any_float,
                    };
                    Ok(())
                }
                Err(ProbeError::NotFloat) => {
                    let prev = self.rewind_to_json()?;
                    let next_count = prev
                        .checked_add(1)
                        .ok_or_else(|| EncodeError("sequence length overflow".into()))?;
                    if prev > 0 {
                        self.state.head.push(b',');
                    }
                    self.mode = SeqMode::Json { count: next_count };
                    value.serialize(BinarySerializer { state: self.state })
                }
                Err(ProbeError::Custom(msg)) => Err(EncodeError(msg)),
            },
        }
    }

    fn finish(mut self) -> Result<&'a mut EncoderState, EncodeError> {
        match self.mode {
            SeqMode::Json { .. } => {
                self.state.head.push(b']');
            }
            SeqMode::PendingF32 {
                data_start,
                count,
                any_float,
            } if count >= MIN_LEN && any_float => {
                while !self.state.data.len().is_multiple_of(8) {
                    self.state.data.push(0);
                }
                let _ = write!(
                    self.state.head,
                    r#"{{"{KEY}":["f32",{data_start},{count}]}}"#
                );
            }
            SeqMode::PendingF64 {
                data_start,
                count,
                any_float,
            } if count >= MIN_LEN && any_float => {
                while !self.state.data.len().is_multiple_of(8) {
                    self.state.data.push(0);
                }
                let _ = write!(
                    self.state.head,
                    r#"{{"{KEY}":["f64",{data_start},{count}]}}"#
                );
            }
            SeqMode::PendingF32 { .. } | SeqMode::PendingF64 { .. } => {
                self.rewind_to_json()?;
                self.state.head.push(b']');
            }
        }
        Ok(self.state)
    }
}

impl SerializeSeq for SeqSerializer<'_> {
    type Ok = ();
    type Error = EncodeError;

    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push_element(value)
    }

    fn end(self) -> Result<(), EncodeError> {
        self.finish().map(|_| ())
    }
}

impl SerializeTuple for SeqSerializer<'_> {
    type Ok = ();
    type Error = EncodeError;

    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push_element(value)
    }

    fn end(self) -> Result<(), EncodeError> {
        self.finish().map(|_| ())
    }
}

impl SerializeTupleStruct for SeqSerializer<'_> {
    type Ok = ();
    type Error = EncodeError;

    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push_element(value)
    }

    fn end(self) -> Result<(), EncodeError> {
        self.finish().map(|_| ())
    }
}

struct TupleVariantSerializer<'a> {
    inner: SeqSerializer<'a>,
}

impl SerializeTupleVariant for TupleVariantSerializer<'_> {
    type Ok = ();
    type Error = EncodeError;

    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.inner.push_element(value)
    }

    fn end(self) -> Result<(), EncodeError> {
        let state = self.inner.finish()?;
        state.head.push(b'}');
        Ok(())
    }
}

struct MapKeySerializer<'a> {
    head: &'a mut Vec<u8>,
}

impl MapKeySerializer<'_> {
    fn write_quoted<T: fmt::Display>(self, v: T) -> Result<(), EncodeError> {
        self.head.push(b'"');
        let _ = write!(self.head, "{v}");
        self.head.push(b'"');
        Ok(())
    }
}

impl Serializer for MapKeySerializer<'_> {
    type Ok = ();
    type Error = EncodeError;

    type SerializeSeq = ser::Impossible<(), EncodeError>;
    type SerializeTuple = ser::Impossible<(), EncodeError>;
    type SerializeTupleStruct = ser::Impossible<(), EncodeError>;
    type SerializeTupleVariant = ser::Impossible<(), EncodeError>;
    type SerializeMap = ser::Impossible<(), EncodeError>;
    type SerializeStruct = ser::Impossible<(), EncodeError>;
    type SerializeStructVariant = ser::Impossible<(), EncodeError>;

    fn serialize_str(self, v: &str) -> Result<(), EncodeError> {
        write_json(self.head, v)
    }
    fn serialize_char(self, v: char) -> Result<(), EncodeError> {
        write_json(self.head, &v)
    }
    fn serialize_i8(self, v: i8) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_i16(self, v: i16) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_i32(self, v: i32) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_i64(self, v: i64) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_i128(self, v: i128) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_u8(self, v: u8) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_u16(self, v: u16) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_u32(self, v: u32) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_u64(self, v: u64) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_u128(self, v: u128) -> Result<(), EncodeError> {
        self.write_quoted(v)
    }
    fn serialize_unit_variant(
        self,
        _name: &'static str,
        _variant_index: u32,
        variant: &'static str,
    ) -> Result<(), EncodeError> {
        write_json(self.head, variant)
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        value: &T,
    ) -> Result<(), EncodeError> {
        value.serialize(self)
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<(), EncodeError> {
        value.serialize(self)
    }

    fn serialize_bool(self, _: bool) -> Result<(), EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_f32(self, _: f32) -> Result<(), EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_f64(self, _: f64) -> Result<(), EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_bytes(self, _: &[u8]) -> Result<(), EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_none(self) -> Result<(), EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_unit(self) -> Result<(), EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<(), EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: &T,
    ) -> Result<(), EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<Self::SerializeSeq, EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_tuple(self, _: usize) -> Result<Self::SerializeTuple, EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeTupleStruct, EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_tuple_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeTupleVariant, EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap, EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeStruct, EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
    fn serialize_struct_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeStructVariant, EncodeError> {
        Err(EncodeError("key must be a string".into()))
    }
}

struct MapSerializer<'a> {
    state: &'a mut EncoderState,
    first: bool,
}

impl SerializeMap for MapSerializer<'_> {
    type Ok = ();
    type Error = EncodeError;

    fn serialize_key<T: ?Sized + Serialize>(&mut self, key: &T) -> Result<(), EncodeError> {
        if !self.first {
            self.state.head.push(b',');
        }
        self.first = false;
        key.serialize(MapKeySerializer {
            head: &mut self.state.head,
        })?;
        self.state.head.push(b':');
        Ok(())
    }

    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        value.serialize(BinarySerializer { state: self.state })
    }

    fn end(self) -> Result<(), EncodeError> {
        self.state.head.push(b'}');
        Ok(())
    }
}

struct StructSerializer<'a> {
    state: &'a mut EncoderState,
    first: bool,
}

impl SerializeStruct for StructSerializer<'_> {
    type Ok = ();
    type Error = EncodeError;

    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), EncodeError> {
        if !self.first {
            self.state.head.push(b',');
        }
        self.first = false;
        write_json(&mut self.state.head, key)?;
        self.state.head.push(b':');
        value.serialize(BinarySerializer { state: self.state })
    }

    fn end(self) -> Result<(), EncodeError> {
        self.state.head.push(b'}');
        Ok(())
    }
}

struct StructVariantSerializer<'a> {
    state: &'a mut EncoderState,
    first: bool,
}

impl SerializeStructVariant for StructVariantSerializer<'_> {
    type Ok = ();
    type Error = EncodeError;

    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), EncodeError> {
        if !self.first {
            self.state.head.push(b',');
        }
        self.first = false;
        write_json(&mut self.state.head, key)?;
        self.state.head.push(b':');
        value.serialize(BinarySerializer { state: self.state })
    }

    fn end(self) -> Result<(), EncodeError> {
        self.state.head.extend_from_slice(b"}}");
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::Value;

    /// Reference decoder; the UI (`ui/src/api/binaryPayload.ts`) and the Python SDK mirror it.
    pub(crate) fn decode(buf: &[u8]) -> Value {
        decode_checked(buf).unwrap()
    }

    /// Same value tree, with every number bit-equal (`to_bits`).
    pub(crate) fn assert_bit_equal(a: &Value, b: &Value, path: &str) {
        match (a, b) {
            (Value::Number(x), Value::Number(y)) if x.is_f64() || y.is_f64() => {
                let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
                assert_eq!(x.to_bits(), y.to_bits(), "{path}: {x} vs {y}");
            }
            (Value::Array(x), Value::Array(y)) => {
                assert_eq!(x.len(), y.len(), "{path}: length");
                for (i, (p, q)) in x.iter().zip(y).enumerate() {
                    assert_bit_equal(p, q, &format!("{path}[{i}]"));
                }
            }
            (Value::Object(x), Value::Object(y)) => {
                assert_eq!(
                    x.keys().collect::<Vec<_>>(),
                    y.keys().collect::<Vec<_>>(),
                    "{path}: keys"
                );
                for (k, p) in x {
                    assert_bit_equal(p, &y[k], &format!("{path}.{k}"));
                }
            }
            _ => assert_eq!(a, b, "{path}"),
        }
    }

    const FIXTURE_JSON: &str = include_str!("../tests/fixtures/binary_payload/payload.json");
    const FIXTURE_BIN: &[u8] = include_bytes!("../tests/fixtures/binary_payload/payload.bin");

    #[test]
    fn round_trip_is_bit_exact_and_matches_the_golden_fixture() {
        let v: Value = serde_json::from_str(FIXTURE_JSON).unwrap();
        let bin = encode(&v).unwrap();
        if std::env::var_os("CGS_REGEN_FIXTURES").is_some() {
            std::fs::write(
                concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/tests/fixtures/binary_payload/payload.bin"
                ),
                &bin,
            )
            .unwrap();
        }
        assert_eq!(
            bin, FIXTURE_BIN,
            "encoder output drifted from the fixture the UI and SDK tests decode"
        );
        assert_bit_equal(&decode(&bin), &v, "$");
        let head = std::str::from_utf8(
            &bin[12..12 + u32::from_le_bytes(bin[8..12].try_into().unwrap()) as usize],
        )
        .unwrap();
        // f64 block, f32 block (with a null), and the integer / short / mixed arrays left inline.
        assert!(head.contains(r#""flux":{"$cgsbin":["f64","#), "{head}");
        assert!(head.contains(r#""values":{"$cgsbin":["f32","#), "{head}");
        assert!(
            head.contains(r#""counts":[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]"#),
            "{head}"
        );
        assert!(head.contains(r#""origin_kpc":[0.1,0.2,0.3]"#), "{head}");
        assert!((12 + head.len()).is_multiple_of(8));
    }

    #[test]
    fn f32_values_survive_exactly_and_negative_zero_keeps_its_sign() {
        let mut xs: Vec<f32> = (0..20).map(|i| i as f32 * 0.1).collect();
        xs[0] = -0.0;
        xs[1] = f32::MAX;
        xs[2] = f32::MIN_POSITIVE / 4.0; // subnormal
        xs[3] = f32::NAN;
        let v = serde_json::to_value(serde_json::json!({ "a": xs })).unwrap();
        let back = decode(&encode(&v).unwrap());
        assert_bit_equal(&back, &v, "$");
        assert!(back["a"][3].is_null());
        assert_eq!(
            back["a"][0].as_f64().unwrap().to_bits(),
            (-0.0f64).to_bits()
        );
    }

    #[test]
    fn accept_negotiation() {
        let mut h = HeaderMap::new();
        assert!(!wants_binary(&h));
        h.insert(header::ACCEPT, HeaderValue::from_static("application/json"));
        assert!(!wants_binary(&h));
        h.insert(
            header::ACCEPT,
            HeaderValue::from_static("Application/X-CGS-Bin;q=1, application/json;q=0.5"),
        );
        assert!(wants_binary(&h));
        h.insert(
            header::ACCEPT,
            HeaderValue::from_static("application/x-cgs-bin; q=0, application/json"),
        );
        assert!(!wants_binary(&h));
        for bad in [
            "application/x-cgs-bin; q=0.000",
            "application/x-cgs-bin; q=-0.5",
            "application/x-cgs-bin; q=+0.5",
            "application/x-cgs-bin; q=1e-1",
            "application/x-cgs-bin; q=1.00000001",
            "application/x-cgs-bin; q=1.5",
            "application/x-cgs-bin; q=NaN",
            "application/x-cgs-bin; q=inf",
            "application/x-cgs-bin; q=abc",
            "application/x-cgs-bin; q=1; q=0",
        ] {
            h.insert(header::ACCEPT, HeaderValue::from_static(bad));
            assert!(!wants_binary(&h), "must reject Accept: {bad}");
        }
    }

    fn make_frame(magic: &[u8; 8], header_json: &[u8], data: &[u8]) -> Vec<u8> {
        let mut head = header_json.to_vec();
        while !(HEADER_PREFIX_LEN + head.len()).is_multiple_of(8) {
            head.push(b' ');
        }
        let mut buf = Vec::with_capacity(HEADER_PREFIX_LEN + head.len() + data.len());
        buf.extend_from_slice(magic);
        buf.extend_from_slice(&(head.len() as u32).to_le_bytes());
        buf.extend_from_slice(&head);
        buf.extend_from_slice(data);
        buf
    }

    #[test]
    fn decode_checked_rejects_bad_magic_versions_truncation_and_bad_refs() {
        assert!(decode_checked(&[]).is_err());
        assert!(decode_checked(b"CGSBIN01").is_err());

        let bad_magic = make_frame(b"NOTCGS01", br#"{}"#, &[]);
        assert!(decode_checked(&bad_magic)
            .unwrap_err()
            .to_string()
            .contains("magic"));

        let bad_ver = make_frame(b"CGSBIN02", br#"{}"#, &[]);
        assert!(decode_checked(&bad_ver)
            .unwrap_err()
            .to_string()
            .contains("version"));

        // Declared header length exceeds buffer length.
        let mut truncated = Vec::new();
        truncated.extend_from_slice(MAGIC);
        truncated.extend_from_slice(&100u32.to_le_bytes());
        truncated.extend_from_slice(br#"{}"#);
        assert!(decode_checked(&truncated)
            .unwrap_err()
            .to_string()
            .contains("truncated"));

        // Unaligned header end offset (12 + 2 = 14).
        let mut unaligned = Vec::new();
        unaligned.extend_from_slice(MAGIC);
        unaligned.extend_from_slice(&2u32.to_le_bytes());
        unaligned.extend_from_slice(br#"{}"#);
        assert!(decode_checked(&unaligned)
            .unwrap_err()
            .to_string()
            .contains("aligned"));

        // Malformed JSON header.
        let bad_json = make_frame(MAGIC, b"{not json", &[]);
        assert!(decode_checked(&bad_json)
            .unwrap_err()
            .to_string()
            .contains("JSON"));

        let sixteen_bytes = [0u8; 16];
        for (hdr, expected) in [
            (
                br#"{"a":{"$cgsbin":["f32",0,4],"extra":1}}"#.as_slice(),
                "extra keys",
            ),
            (br#"{"a":{"$cgsbin":["f32",0]}}"#.as_slice(), "3 elements"),
            (
                br#"{"a":{"$cgsbin":["f16",0,4]}}"#.as_slice(),
                "unsupported $cgsbin dtype",
            ),
            (
                br#"{"a":{"$cgsbin":["f32",-4,1]}}"#.as_slice(),
                "non-negative",
            ),
            (
                br#"{"a":{"$cgsbin":["f32",2,1]}}"#.as_slice(),
                "not aligned",
            ),
            (
                br#"{"a":{"$cgsbin":["f64",0,2305843009213693952]}}"#.as_slice(),
                "overflow",
            ),
            (
                br#"{"a":{"$cgsbin":["f32",12,4]}}"#.as_slice(),
                "out of bounds",
            ),
        ] {
            let frame = make_frame(MAGIC, hdr, &sixteen_bytes);
            let err = decode_checked(&frame)
                .expect_err(&format!("must reject {}", String::from_utf8_lossy(hdr)));
            assert!(
                err.to_string().contains(expected),
                "expected {expected:?} in {err:?}"
            );
        }

        // Element amplification cap.
        let amp = make_frame(
            MAGIC,
            br#"{"a":{"$cgsbin":["f32",0,4]},"b":{"$cgsbin":["f32",0,4]}}"#,
            &sixteen_bytes,
        );
        assert!(decode_checked_with_limits(&amp, 16, 7)
            .unwrap_err()
            .to_string()
            .contains("element count"));

        // Depth cap.
        let deep = make_frame(MAGIC, b"[[[[[]]]]]", &[]);
        assert!(decode_checked_with_limits(&deep, 3, 16)
            .unwrap_err()
            .to_string()
            .contains("depth"));
    }

    #[test]
    fn non_finite_floats_and_large_f64_values_are_handled_safely() {
        #[derive(serde::Serialize)]
        struct NonFiniteCase {
            scalar_nan: f64,
            scalar_inf: f32,
            all_non_finite: Vec<f64>,
            mixed_f32: Vec<f32>,
            mixed_f64: Vec<f64>,
        }

        let mut mixed_f32: Vec<f32> = (0..18).map(|i| i as f32).collect();
        mixed_f32[0] = f32::NAN;
        mixed_f32[1] = f32::INFINITY;
        mixed_f32[2] = f32::NEG_INFINITY;

        let mut mixed_f64: Vec<f64> = (0..18).map(|i| i as f64 * 0.5).collect();
        mixed_f64[0] = f64::NAN;
        mixed_f64[1] = f64::INFINITY;
        mixed_f64[2] = f64::NEG_INFINITY;
        mixed_f64[3] = 1e40_f64; // exceeds f32::MAX, must upgrade to f64 losslessly

        let payload = NonFiniteCase {
            scalar_nan: f64::NAN,
            scalar_inf: f32::INFINITY,
            all_non_finite: (0..16)
                .map(|i| match i % 3 {
                    0 => f64::NAN,
                    1 => f64::INFINITY,
                    _ => f64::NEG_INFINITY,
                })
                .collect(),
            mixed_f32,
            mixed_f64,
        };

        let bin = encode(&payload).unwrap();
        let decoded = decode_checked(&bin).unwrap();
        assert!(decoded["scalar_nan"].is_null());
        assert!(decoded["scalar_inf"].is_null());
        assert!(decoded["all_non_finite"]
            .as_array()
            .unwrap()
            .iter()
            .all(Value::is_null));
        for i in 0..3 {
            assert!(decoded["mixed_f32"][i].is_null());
            assert!(decoded["mixed_f64"][i].is_null());
        }
        assert_eq!(
            decoded["mixed_f64"][3].as_f64().unwrap().to_bits(),
            1e40_f64.to_bits()
        );

        // Inf values injected directly into the binary data section also decode as null.
        let mut raw_data = Vec::new();
        raw_data.extend_from_slice(&f64::INFINITY.to_le_bytes());
        raw_data.extend_from_slice(&f64::NEG_INFINITY.to_le_bytes());
        raw_data.extend_from_slice(&f64::NAN.to_le_bytes());
        let raw_frame = make_frame(MAGIC, br#"{"x":{"$cgsbin":["f64",0,3]}}"#, &raw_data);
        let raw_decoded = decode_checked(&raw_frame).unwrap();
        assert!(raw_decoded["x"]
            .as_array()
            .unwrap()
            .iter()
            .all(Value::is_null));
    }

    /// JSON text writes an f32 as its shortest f32 decimal, which parses to a different double
    /// than the widened f32 the binary block carries. Those numbers must agree once rounded to
    /// f32; every other number must be bit-equal.
    fn assert_wire_equal(json: &Value, bin: &Value, path: &str) {
        match (json, bin) {
            (Value::Number(a), Value::Number(b)) if a.is_f64() || b.is_f64() => {
                let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
                let same_f32 = f64::from(b as f32).to_bits() == b.to_bits()
                    && (a as f32).to_bits() == (b as f32).to_bits();
                assert!(a.to_bits() == b.to_bits() || same_f32, "{path}: {a} vs {b}");
            }
            (Value::Array(x), Value::Array(y)) => {
                assert_eq!(x.len(), y.len(), "{path}: length");
                for (i, (p, q)) in x.iter().zip(y).enumerate() {
                    assert_wire_equal(p, q, &format!("{path}[{i}]"));
                }
            }
            (Value::Object(x), Value::Object(y)) => {
                assert_eq!(
                    x.keys().collect::<Vec<_>>(),
                    y.keys().collect::<Vec<_>>(),
                    "{path}: keys"
                );
                for (k, p) in x {
                    assert_wire_equal(p, &y[k], &format!("{path}.{k}"));
                }
            }
            _ => assert_eq!(json, bin, "{path}"),
        }
    }

    /// Wall-clock timings differ between two requests.
    fn mask_timings(v: &mut Value) {
        match v {
            Value::Object(m) => {
                m.retain(|k, _| !k.ends_with("_ms"));
                m.values_mut().for_each(mask_timings);
            }
            Value::Array(a) => a.iter_mut().for_each(mask_timings),
            _ => {}
        }
    }

    #[tokio::test]
    async fn every_negotiated_endpoint_returns_the_same_values_as_json() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let app = crate::build_router(crate::AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-binary-payload"),
        ));
        let ray = serde_json::json!({
            "origin_kpc": [20.0, 5.0, -200.0], "direction": [0.0, 0.0, 1.0],
            "length_kpc": 400.0, "num_samples": 256
        });
        let synthesis = serde_json::json!({
            "v_min_kms": -500.0, "v_max_kms": 500.0, "num_pixels": 401, "b_turb_kms": 5.0,
            "resolving_power": 20000.0, "snr": 30.0, "noise_seed": 42, "run_voigt_fit": false
        });
        let object = serde_json::json!({ "object_id": "demo-cgm-488530", "scale": "CGM" });
        let with_object = |mut b: Value| {
            b.as_object_mut()
                .unwrap()
                .extend(object.as_object().unwrap().clone());
            b
        };
        let cases: Vec<(&str, &str, Option<Value>)> = vec![
            (
                "POST",
                "/api/ray/cast",
                Some(with_object(
                    serde_json::json!({ "ray": ray, "synthesis": synthesis }),
                )),
            ),
            (
                "POST",
                "/api/spectrum",
                Some(with_object(
                    serde_json::json!({ "ray": ray, "synthesis": synthesis }),
                )),
            ),
            (
                "GET",
                "/api/spectrum?object_id=demo-cgm-488530&scale=CGM&impact_b=30&num_pixels=256",
                None,
            ),
            (
                "POST",
                "/api/ray/bundle",
                Some(with_object(serde_json::json!({
                    "roi": { "x0_kpc": -40.0, "y0_kpc": -40.0, "x1_kpc": 40.0, "y1_kpc": 40.0,
                             "depth_start_frac": 0.1, "depth_end_frac": 0.9 },
                    "grid_n": 2, "ion": "OVI", "log_n_thresh": 13.5
                }))),
            ),
            (
                "POST",
                "/api/maps/render",
                Some(
                    serde_json::json!({ "field": "T", "weight": "mass", "method": "weighted", "n_pix": 64, "demo_scale": "cgm" }),
                ),
            ),
            (
                "POST",
                "/api/projections/map",
                Some(serde_json::json!({
                    "maps": ["xray_soft", "compton_y", "frb_dm", "faraday_rm"], "size": 64, "view": "face", "demo_scale": "icm"
                })),
            ),
            (
                "POST",
                "/api/maps/panel-grid",
                Some(serde_json::json!({
                    "panels": ["T", "density"], "resolution": 32, "view": "face", "demo_scale": "cgm"
                })),
            ),
            (
                "POST",
                "/api/raycast/compound",
                Some(with_object(serde_json::json!({
                    "origin_kpc": [20.0, 5.0, -100.0],
                    "direction": [0.0, 0.0, 1.0],
                    "total_length_kpc": 200.0,
                    "include_samples": true,
                    "include_spectra": true,
                    "synthesis": synthesis
                }))),
            ),
        ];
        for (method, uri, body) in cases {
            let call = |accept: &'static str| {
                let app = app.clone();
                let body = body.clone();
                async move {
                    let mut req = Request::builder()
                        .method(method)
                        .uri(uri)
                        .header(header::ACCEPT, accept);
                    if body.is_some() {
                        req = req.header(header::CONTENT_TYPE, "application/json");
                    }
                    let req = req
                        .body(body.map_or(Body::empty(), |b| Body::from(b.to_string())))
                        .unwrap();
                    let resp = app.oneshot(req).await.unwrap();
                    assert_eq!(resp.status(), axum::http::StatusCode::OK, "{uri}");
                    let ct = resp.headers()[header::CONTENT_TYPE]
                        .to_str()
                        .unwrap()
                        .to_string();
                    let vary = resp
                        .headers()
                        .get(header::VARY)
                        .map(|v| v.to_str().unwrap().to_string());
                    assert_eq!(vary.as_deref(), Some("accept"), "{uri}");
                    (ct, resp.into_body().collect().await.unwrap().to_bytes())
                }
            };
            let (ct1, j1) = call("application/json").await;
            let (_, j2) = call("application/json").await;
            let (ct3, b) = call(MIME).await;
            assert!(ct1.starts_with("application/json"), "{uri}: {ct1}");
            assert_eq!(ct3, MIME, "{uri}");
            let mut j1: Value = serde_json::from_slice(&j1).unwrap();
            let mut j2: Value = serde_json::from_slice(&j2).unwrap();
            let mut bv = decode(&b);
            mask_timings(&mut j1);
            mask_timings(&mut j2);
            mask_timings(&mut bv);
            // The endpoint must be deterministic first, so a failure below is the encoder's.
            assert_bit_equal(&j1, &j2, uri);
            assert_wire_equal(&j1, &bv, uri);
            let json_len = serde_json::to_vec(&j1).unwrap().len();
            assert!(
                b.len() < json_len,
                "{uri}: binary {} B is not smaller than JSON {json_len} B",
                b.len()
            );
        }
    }

    #[tokio::test]
    async fn drawn_array_flags_omit_flux_true_and_flux_lsf_without_changing_kinematics() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let app = crate::build_router(crate::AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-binary-drawn-arrays"),
        ));
        let base_req = serde_json::json!({
            "object_id": "demo-cgm-488530",
            "scale": "CGM",
            "ray": {
                "origin_kpc": [20.0, 5.0, -200.0],
                "direction": [0.0, 0.0, 1.0],
                "length_kpc": 400.0,
                "num_samples": 128
            },
            "synthesis": {
                "v_min_kms": -500.0, "v_max_kms": 500.0, "num_pixels": 201,
                "b_turb_kms": 5.0, "resolving_power": 20000.0, "snr": 30.0,
                "noise_seed": 42, "run_voigt_fit": false
            },
            "include_samples": false
        });
        let mut trimmed_req = base_req.clone();
        trimmed_req["include_flux_true"] = serde_json::json!(false);
        trimmed_req["include_flux_lsf"] = serde_json::json!(false);

        let send = |body: Value| {
            let app = app.clone();
            async move {
                let req = Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::ACCEPT, MIME)
                    .body(Body::from(body.to_string()))
                    .unwrap();
                let resp = app.oneshot(req).await.unwrap();
                assert_eq!(resp.status(), axum::http::StatusCode::OK);
                assert_eq!(resp.headers()[header::CONTENT_TYPE], MIME);
                resp.into_body().collect().await.unwrap().to_bytes()
            }
        };

        let full_bytes = send(base_req).await;
        let trimmed_bytes = send(trimmed_req).await;
        assert!(
            trimmed_bytes.len() < full_bytes.len(),
            "omitting flux_true/flux_lsf should shrink binary payload ({} vs {})",
            trimmed_bytes.len(),
            full_bytes.len()
        );

        let full = decode(&full_bytes);
        let trimmed = decode(&trimmed_bytes);
        let full_specs = full["spectra"].as_array().unwrap();
        let trimmed_specs = trimmed["spectra"].as_array().unwrap();
        assert_eq!(full_specs.len(), trimmed_specs.len());
        for (a, b) in full_specs.iter().zip(trimmed_specs.iter()) {
            assert!(a.get("flux_true").is_some());
            assert!(a.get("flux_lsf").is_some());
            assert!(b.get("flux_true").is_none());
            assert!(b.get("flux_lsf").is_none());
            assert_bit_equal(&a["kinematics"], &b["kinematics"], "kinematics");
            assert_bit_equal(&a["flux_observed"], &b["flux_observed"], "flux_observed");
        }
    }

    #[test]
    fn streaming_encoder_handles_f32_f64_upgrade_and_rewind_on_structs() {
        #[derive(serde::Serialize)]
        struct SampleStruct {
            f32_direct: Vec<f32>,
            f64_upgraded: Vec<f64>,
            opt_f32: Vec<Option<f32>>,
            all_none: Vec<Option<f64>>,
            short_f32: Vec<f32>,
            nested_rows: Vec<Vec<f64>>,
            enum_tuple: TestEnum,
            enum_struct: TestEnum,
        }

        #[derive(serde::Serialize)]
        enum TestEnum {
            Pair(f64, String),
            Named { vals: Vec<f32> },
        }

        let mut f64_upgraded = vec![0.5_f64; 20];
        f64_upgraded[15] = 0.1_f64; // triggers PendingF32 -> PendingF64 mid-stream
        let payload = SampleStruct {
            f32_direct: (0..32).map(|i| i as f32 * 0.25).collect(),
            f64_upgraded,
            opt_f32: (0..18)
                .map(|i| if i == 4 { None } else { Some(i as f32 * 0.5) })
                .collect(),
            all_none: vec![None; 20],
            short_f32: vec![1.0, 2.0, 3.0],
            nested_rows: (0..20)
                .map(|r| (0..16).map(|c| r as f64 + c as f64 * 0.1).collect())
                .collect(),
            enum_tuple: TestEnum::Pair(1.5, "ok".into()),
            enum_struct: TestEnum::Named {
                vals: (0..16).map(|i| i as f32).collect(),
            },
        };

        let bin = encode(&payload).unwrap();
        let decoded = decode(&bin);
        let as_json: Value = serde_json::from_slice(&serde_json::to_vec(&payload).unwrap()).unwrap();
        assert_wire_equal(&as_json, &decoded, "$");
        let head = std::str::from_utf8(
            &bin[12..12 + u32::from_le_bytes(bin[8..12].try_into().unwrap()) as usize],
        )
        .unwrap();
        assert!(head.contains(r#""f32_direct":{"$cgsbin":["f32","#), "{head}");
        assert!(head.contains(r#""f64_upgraded":{"$cgsbin":["f64","#), "{head}");
        assert!(head.contains(r#""opt_f32":{"$cgsbin":["f32","#), "{head}");
        assert!(head.contains(r#""all_none":[null,null,"#), "{head}");
        assert!(head.contains(r#""vals":{"$cgsbin":["f32","#), "{head}");
    }
}
