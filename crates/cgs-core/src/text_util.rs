//! Shared pure-Rust text sanitization and LaTeX escaping utilities
//! consolidated across `cgs-core`.

/// Escape text safely for LaTeX / AASTeX (`\`, `{`, `}`, `$`, `&`, `#`, `_`, `%`, `~`, `^`).
///
/// Runs of characters that need no escaping are copied with a single `push_str` slice copy
/// instead of one `push` per character.
pub fn escape_latex(input: &str) -> String {
    let mut out = String::with_capacity(input.len().saturating_add(16));
    let mut run_start = 0usize;
    for (idx, ch) in input.char_indices() {
        let replacement: Option<&str> = match ch {
            '\\' => Some("\\textbackslash{}"),
            '{' => Some("\\{"),
            '}' => Some("\\}"),
            '$' => Some("\\$"),
            '&' => Some("\\&"),
            '#' => Some("\\#"),
            '_' => Some("\\_"),
            '%' => Some("\\%"),
            '~' => Some("\\textasciitilde{}"),
            '^' => Some("\\textasciicircum{}"),
            '\n' | '\r' | '\t' => Some(" "),
            c if c.is_control() => Some(""),
            _ => None,
        };
        if let Some(rep) = replacement {
            out.push_str(&input[run_start..idx]);
            out.push_str(rep);
            run_start = idx + ch.len_utf8();
        }
    }
    out.push_str(&input[run_start..]);
    out
}

#[inline]
fn is_version_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+')
}

/// Sanitize a version string from external subprocess stdout to safe ASCII version tokens
/// (`[A-Za-z0-9._+-]`, capped at 32 characters).
pub fn sanitize_version_string(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let mut cleaned = String::with_capacity(trimmed.len().min(32));
    cleaned.extend(trimmed.chars().filter(|&c| is_version_char(c)).take(32));
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Convenience wrapper over [`sanitize_version_string`] for `Option<String>` inputs.
///
/// Already-clean inputs (non-empty, `<= 32` allowed ASCII characters, no surrounding
/// whitespace) are returned by moving the owned `String` without reallocating.
pub fn sanitize_version_opt(raw: Option<String>) -> Option<String> {
    let s = raw?;
    if !s.is_empty() && s.len() <= 32 && s.chars().all(is_version_char) {
        return Some(s);
    }
    sanitize_version_string(&s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_escape_latex_special_chars_and_control() {
        assert_eq!(
            escape_latex(r"a\b{c}d$e&f#g_h%i~j^k"),
            r"a\textbackslash{}b\{c\}d\$e\&f\#g\_h\%i\textasciitilde{}j\textasciicircum{}k"
        );
        assert_eq!(escape_latex("line1\nline2\tline3\x07"), "line1 line2 line3");
    }

    #[test]
    fn test_sanitize_version_string_and_opt() {
        assert_eq!(
            sanitize_version_string("  1.2.3-rc1+build_4 \n"),
            Some("1.2.3-rc1+build_4".to_string())
        );
        assert_eq!(sanitize_version_string("   "), None);
        assert_eq!(sanitize_version_string("///"), None);
        assert_eq!(
            sanitize_version_string(&"9".repeat(64)).unwrap().len(),
            32
        );
        assert_eq!(sanitize_version_opt(None), None);
        assert_eq!(
            sanitize_version_opt(Some("2.0.1".to_string())),
            Some("2.0.1".to_string())
        );
    }

    fn escape_latex_reference(input: &str) -> String {
        let mut out = String::new();
        for ch in input.chars() {
            match ch {
                '\\' => out.push_str("\\textbackslash{}"),
                '{' => out.push_str("\\{"),
                '}' => out.push_str("\\}"),
                '$' => out.push_str("\\$"),
                '&' => out.push_str("\\&"),
                '#' => out.push_str("\\#"),
                '_' => out.push_str("\\_"),
                '%' => out.push_str("\\%"),
                '~' => out.push_str("\\textasciitilde{}"),
                '^' => out.push_str("\\textasciicircum{}"),
                '\n' | '\r' | '\t' => out.push(' '),
                c if c.is_control() => {}
                other => out.push(other),
            }
        }
        out
    }

    fn sanitize_version_reference(raw: &str) -> Option<String> {
        let cleaned: String = raw
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
            .take(32)
            .collect();
        if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        }
    }

    #[test]
    fn wave114b_text_util_golden_parity() {
        let corpus: Vec<String> = vec![
            String::new(),
            "plain ascii text without specials".into(),
            r"a\b{c}d$e&f#g_h%i~j^k".into(),
            "line1\nline2\r\nline3\tend\x07\x00\x1b".into(),
            "Hα 6563 Å — [O III] λ5007 \u{85}\u{9f}\u{7f} ünïcödé_100%".into(),
            "\\\\{{}}$$&&##__%%~~^^".into(),
            "trailing special_".into(),
            "_leading special".into(),
            "emoji 🚀 & math ∫ε ds_cm".into(),
            "x".repeat(4096) + "_" + &"y".repeat(17),
        ];
        for s in &corpus {
            assert_eq!(escape_latex(s), escape_latex_reference(s), "escape_latex mismatch for {s:?}");
        }

        let versions: Vec<String> = vec![
            String::new(),
            "   ".into(),
            "1.2.3".into(),
            " 1.2.3 ".into(),
            "v2.0.1-rc1+build_7".into(),
            "Python 3.11.4\n".into(),
            "9".repeat(32),
            "9".repeat(33),
            "é1.0ü".into(),
            "///".into(),
            "1.0\x00".into(),
            "a".repeat(31) + "é",
        ];
        for v in &versions {
            let reference = sanitize_version_reference(v);
            assert_eq!(sanitize_version_string(v), reference, "sanitize mismatch for {v:?}");
            assert_eq!(sanitize_version_opt(Some(v.clone())), reference, "opt mismatch for {v:?}");
        }
        assert_eq!(sanitize_version_opt(None), None);
    }

    #[test]
    fn r8_t1w11_escape_latex_utf8_boundaries_and_controls() {
        // Multi-byte UTF-8 (2-, 3-, and 4-byte scalars) immediately adjacent to every special/control char.
        let cases = [
            ("", ""),
            ("\x00\x01\x07\x0b\x0c\x1b\x7f\u{0080}\u{0085}\u{009f}", ""),
            ("α\\β{γ}δ$ε&ζ#η_θ%ι~κ^λ", "α\\textbackslash{}β\\{γ\\}δ\\$ε\\&ζ\\#η\\_θ\\%ι\\textasciitilde{}κ\\textasciicircum{}λ"),
            ("🚀\n☄️\r🌟\t🌌", "🚀 ☄️ 🌟 🌌"),
            ("Å\u{0085}_λ\u{009f}%🚀", "Å\\_λ\\%🚀"),
            ("é", "é"),
            ("日本語_テスト", "日本語\\_テスト"),
        ];
        for (input, expected) in cases {
            assert_eq!(escape_latex(input), expected, "escape_latex failed for {input:?}");
        }
        // Long multi-byte run verifies no byte-index slicing panic across buffer growth.
        let long_utf8 = format!("{}_{}", "λ".repeat(1024), "🚀".repeat(512));
        let escaped = escape_latex(&long_utf8);
        assert!(escaped.contains("\\_"));
        assert_eq!(escaped.len(), long_utf8.len() + 1);
    }

    #[test]
    fn r8_t1w11_sanitize_version_utf8_boundaries_and_caps() {
        // Unicode whitespace trimming and embedded multi-byte characters.
        assert_eq!(
            sanitize_version_string("\u{00A0}\u{2003}v1é.2🚀.3\u{3000}"),
            Some("v1.2.3".to_string())
        );
        assert_eq!(
            sanitize_version_string("\x00\x1b1.2\u{0085}.3\x7f"),
            Some("1.2.3".to_string())
        );
        // Multi-byte scalar straddling byte offset 32 must not split UTF-8 or panic.
        let straddle = format!("{}é2345", "1".repeat(30));
        assert_eq!(
            sanitize_version_string(&straddle),
            Some(format!("{}23", "1".repeat(30)))
        );
        assert_eq!(
            sanitize_version_opt(Some(straddle)),
            Some(format!("{}23", "1".repeat(30)))
        );
        // All non-ASCII / disallowed characters within <= 32 bytes take slow path and return None.
        assert_eq!(sanitize_version_string("ééé🚀"), None);
        assert_eq!(sanitize_version_opt(Some("ééé🚀".to_string())), None);
        // Exact 32-char valid ASCII fast path vs 33-char truncation.
        let exact_32 = "a".repeat(32);
        assert_eq!(sanitize_version_opt(Some(exact_32.clone())), Some(exact_32));
        let over_33 = format!("{}9", "a".repeat(32));
        assert_eq!(sanitize_version_opt(Some(over_33)), Some("a".repeat(32)));
        // Whitespace-padded short valid token bypasses fast path and still trims cleanly.
        assert_eq!(
            sanitize_version_opt(Some(" 3.12.1 ".to_string())),
            Some("3.12.1".to_string())
        );
    }
}
