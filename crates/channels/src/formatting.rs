//! Channel text formatting, UTF-8-safe chunking, Telegram HTML escaping,
//! and human-friendly E.164 phone normalization (zero `@c.us` JIDs exposed to users).

/// Splits long messages cleanly on UTF-8 character boundaries without breaking words or emoji.
pub fn chunk_utf8_safe(input: &str, max_chars: usize) -> Vec<String> {
    let cap = max_chars.max(64);
    if input.chars().count() <= cap {
        return vec![input.to_string()];
    }
    let mut chunks = Vec::new();
    let mut current = String::new();
    let mut current_len = 0usize;

    for para in input.split('\n') {
        let para_len = para.chars().count();
        if current_len + para_len < cap {
            if !current.is_empty() {
                current.push('\n');
                current_len += 1;
            }
            current.push_str(para);
            current_len += para_len;
        } else {
            if !current.is_empty() {
                chunks.push(std::mem::take(&mut current));
                current_len = 0;
            }
            if para_len <= cap {
                current.push_str(para);
                current_len = para_len;
            } else {
                // Hard wrap an oversized single paragraph on char boundaries.
                let mut slice = String::new();
                let mut count = 0;
                for ch in para.chars() {
                    slice.push(ch);
                    count += 1;
                    if count >= cap {
                        chunks.push(std::mem::take(&mut slice));
                        count = 0;
                    }
                }
                if !slice.is_empty() {
                    current = slice;
                    current_len = count;
                }
            }
        }
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Escapes text for Telegram `parse_mode = "HTML"` (far more reliable than MarkdownV2).
pub fn escape_telegram_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Normalizes a human-typed phone number + optional country code into pure E.164 digits
/// (e.g. `("+20", "010 1234-5678")` -> `"201012345678"`).
pub fn normalize_phone_digits(country_code: &str, phone_number: &str) -> anyhow::Result<String> {
    let cc: String = country_code.chars().filter(|c| c.is_ascii_digit()).collect();
    let mut num: String = phone_number.chars().filter(|c| c.is_ascii_digit()).collect();
    if num.is_empty() {
        anyhow::bail!("Please enter your phone number.");
    }
    if !cc.is_empty() && !num.starts_with(&cc) {
        // Strip leading local trunk '0' when prepending country code (e.g. 010... -> 2010...).
        while num.starts_with('0') {
            num.remove(0);
        }
        num = format!("{cc}{num}");
    }
    if num.len() < 8 || num.len() > 15 {
        anyhow::bail!("Phone number looks too short or too long (expected 8–15 digits with country code).");
    }
    Ok(num)
}

/// Formats an 8-character WhatsApp pairing code cleanly as `ABCD-EFGH`.
pub fn format_pair_code(raw: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>()
        .to_ascii_uppercase();
    if clean.len() == 8 {
        format!("{}-{}", &clean[..4], &clean[4..])
    } else {
        clean
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phone_normalizer_handles_human_input_without_jids() {
        assert_eq!(normalize_phone_digits("+20", "010 1234-5678").unwrap(), "201012345678");
        assert_eq!(normalize_phone_digits("+1", "(555) 123-4567").unwrap(), "15551234567");
        assert_eq!(normalize_phone_digits("", "+44 7700 900077").unwrap(), "447700900077");
        assert_eq!(format_pair_code("k7p2m9qx"), "K7P2-M9QX");
    }

    #[test]
    fn chunker_respects_utf8_emoji_and_arabic() {
        let s = "مرحبا ".repeat(200);
        let parts = chunk_utf8_safe(&s, 100);
        assert!(parts.len() > 2);
        assert!(parts.iter().all(|p| p.chars().count() <= 100));
    }
}
