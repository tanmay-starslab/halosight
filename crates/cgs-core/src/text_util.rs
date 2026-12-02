//! Shared pure-Rust text sanitization and LaTeX escaping utilities
//! consolidated across `cgs-core`.

/// Escape text safely for LaTeX / AASTeX (`\`, `{`, `}`, `$`, `&`, `#`, `_`, `%`, `~`, `^`).
pub fn escape_latex(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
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

/// Sanitize a version string from external subprocess stdout to safe ASCII version tokens
/// (`[A-Za-z0-9._+-]`, capped at 32 characters).
pub fn sanitize_version_string(raw: &str) -> Option<String> {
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

/// Convenience wrapper over [`sanitize_version_string`] for `Option<String>` inputs.
pub fn sanitize_version_opt(raw: Option<String>) -> Option<String> {
    raw.as_deref().and_then(sanitize_version_string)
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
}
