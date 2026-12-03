//! Shared pure-Rust text sanitization and LaTeX escaping utilities
//! consolidated across `cgs-core`.

/// Escape text safely for LaTeX / AASTeX (`\`, `{`, `}`, `$`, `&`, `#`, `_`, `%`, `~`, `^`).
///
/// Runs of characters that need no escaping are copied with a single `push_str` slice copy
/// instead of one `push` per character.
pub fn escape_latex(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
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
}
