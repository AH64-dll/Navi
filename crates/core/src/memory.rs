//! Pure-Rust hybrid memory engine (FTS5 + in-process cosine similarity vector search)
//! and automatic learned-memory extractor with secret blocking + Jaccard dedup.
//! Zero C-extension linking dependencies (`sqlite-vec` not needed for <50k personal memories).

use std::collections::HashSet;

use crate::security::contains_secret;

pub const EMBEDDING_DIMS: usize = 64;

/// Computes a lightweight normalized 64-dim character-trigram + token feature vector in pure Rust.
/// Fast (<0.05ms), deterministic, multilingual-safe (works for English and Arabic).
pub fn embed_text(text: &str) -> [f32; EMBEDDING_DIMS] {
    let mut vec = [0.0f32; EMBEDDING_DIMS];
    let lower = text.to_lowercase();

    for token in lower.split(|c: char| !c.is_alphanumeric()) {
        if token.len() < 2 {
            continue;
        }
        let h = fnv1a_64(token.as_bytes());
        let idx = (h as usize) % EMBEDDING_DIMS;
        let sign = if (h >> 63) == 0 { 1.0 } else { -1.0 };
        vec[idx] += 2.0 * sign;

        let chars: Vec<char> = token.chars().collect();
        for w in chars.windows(3) {
            let tri: String = w.iter().collect();
            let th = fnv1a_64(tri.as_bytes());
            let tidx = (th as usize) % EMBEDDING_DIMS;
            let tsign = if (th >> 63) == 0 { 1.0 } else { -1.0 };
            vec[tidx] += tsign;
        }
    }

    let norm = vec.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        for x in &mut vec {
            *x /= norm;
        }
    }
    vec
}

pub fn encode_embedding(vec: &[f32; EMBEDDING_DIMS]) -> Vec<u8> {
    let mut out = Vec::with_capacity(EMBEDDING_DIMS * 4);
    for v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

pub fn decode_embedding(bytes: &[u8]) -> Option<[f32; EMBEDDING_DIMS]> {
    if bytes.len() != EMBEDDING_DIMS * 4 {
        return None;
    }
    let mut out = [0.0f32; EMBEDDING_DIMS];
    for (i, chunk) in bytes.chunks_exact(4).enumerate() {
        out[i] = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
    }
    Some(out)
}

pub fn cosine_similarity(a: &[f32; EMBEDDING_DIMS], b: &[f32; EMBEDDING_DIMS]) -> f32 {
    a.iter().zip(b.iter()).map(|(x, y)| x * y).sum()
}

/// Token Jaccard similarity for deduplicating near-identical learned memories.
pub fn jaccard_similarity(a: &str, b: &str) -> f32 {
    let sa: HashSet<String> = a
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.len() >= 2)
        .map(str::to_string)
        .collect();
    let sb: HashSet<String> = b
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.len() >= 2)
        .map(str::to_string)
        .collect();
    if sa.is_empty() || sb.is_empty() {
        return 0.0;
    }
    let inter = sa.intersection(&sb).count() as f32;
    let union = sa.union(&sb).count() as f32;
    inter / union
}

/// Extracts candidate durable user preferences/facts from a private DM message,
/// strictly blocking anything that looks like a password, API key, or secret.
pub fn extract_safe_memories(user_message: &str) -> Vec<(String, &'static str)> {
    if contains_secret(user_message) {
        return Vec::new();
    }
    let trimmed = user_message.trim();
    if trimmed.len() < 12 || trimmed.len() > 400 {
        return Vec::new();
    }
    let lower = trimmed.to_lowercase();
    let triggers: &[(&str, &str)] = &[
        ("remember that ", "fact"),
        ("remember: ", "fact"),
        ("my name is ", "profile"),
        ("i live in ", "profile"),
        ("i prefer ", "preference"),
        ("always use ", "preference"),
        ("never use ", "preference"),
        ("my timezone is ", "profile"),
        ("افتكر ان ", "fact"),
        ("اسمي ", "profile"),
    ];
    for (prefix, category) in triggers {
        if lower.contains(prefix) {
            return vec![(trimmed.to_string(), *category)];
        }
    }
    Vec::new()
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_extractor_blocks_secrets_and_captures_preferences() {
        assert!(
            extract_safe_memories("Remember that my OpenRouter key is sk-or-v1-1234567890abcdef1234567890abcdef")
                .is_empty()
        );
        let mems = extract_safe_memories("Please remember that I prefer window seats on morning flights.");
        assert_eq!(mems.len(), 1);
        assert_eq!(mems[0].1, "fact");
    }

    #[test]
    fn cosine_and_jaccard_rank_similar_memories_higher() {
        let q = embed_text("morning flight window seat");
        let close = embed_text("I prefer window seats on morning flights");
        let far = embed_text("buy groceries tomatoes and olive oil");
        assert!(cosine_similarity(&q, &close) > cosine_similarity(&q, &far));
        assert!(jaccard_similarity("prefer window seats", "prefer window seats always") > 0.6);
    }
}
