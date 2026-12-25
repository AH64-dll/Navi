//! Role-routed Instinct SKILL.md loader, zero-dependency YAML frontmatter parser,
//! progressive `references/` discovery, and `skills/sites/INDEX.tsv` site-pack index.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentRole {
    MainAgent,
    TaskAgent,
}

impl AgentRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::MainAgent => "main_agent",
            Self::TaskAgent => "task_agent",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillEntry {
    pub name: String,
    pub description: String,
    pub roles: Vec<String>,
    pub individual_only: bool,
    pub path: PathBuf,
    pub references: Vec<String>,
    pub body_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SitePackEntry {
    pub site: String,
    pub folder: String,
    pub summary: String,
    pub capabilities: String,
    pub dir_path: PathBuf,
}

#[derive(Debug, Clone, Default)]
pub struct SkillRegistry {
    pub platform_skills: Vec<SkillEntry>,
    pub site_packs: Vec<SitePackEntry>,
}

impl SkillRegistry {
    pub fn load_from_dir(skills_root: &Path) -> Self {
        let mut reg = Self::default();

        // 1. Load platform skills (`skills/platform/<name>/SKILL.md`)
        let platform_dir = skills_root.join("platform");
        if let Ok(entries) = std::fs::read_dir(&platform_dir) {
            for entry in entries.flatten() {
                let dir = entry.path();
                let skill_file = dir.join("SKILL.md");
                if !skill_file.is_file() {
                    continue;
                }
                if let Ok(raw) = std::fs::read_to_string(&skill_file) {
                    let parsed = parse_skill_markdown(&raw, &dir);
                    reg.platform_skills.push(parsed);
                }
            }
        }
        reg.platform_skills.sort_by(|a, b| a.name.cmp(&b.name));

        // 2. Load site packs (`skills/sites/INDEX.tsv`: sites, folder, summary, capabilities, entry)
        let sites_dir = skills_root.join("sites");
        let index_path = sites_dir.join("INDEX.tsv");
        if let Ok(raw) = std::fs::read_to_string(&index_path) {
            for line in raw.lines().skip(1) {
                let cols: Vec<&str> = line.split('\t').collect();
                let Some(site) = cols.first().map(|s| s.trim()).filter(|s| !s.is_empty()) else {
                    continue;
                };
                let folder = cols
                    .get(1)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(site);
                let summary = cols.get(2).map(|s| s.trim()).unwrap_or("").to_string();
                let capabilities = cols.get(3).map(|s| s.trim()).unwrap_or("").to_string();
                reg.site_packs.push(SitePackEntry {
                    site: site.to_string(),
                    folder: folder.to_string(),
                    summary,
                    capabilities,
                    dir_path: sites_dir.join(folder),
                });
            }
        }

        reg
    }

    /// Selects the most relevant skills for the given role and user message without bloating context.
    pub fn match_skills(&self, role: AgentRole, query: &str, max: usize) -> Vec<&SkillEntry> {
        self.match_skills_scoped(role, query, false, max)
    }

    /// Role + privacy-scoped skill matching (excludes individual-only skills in group/external chats).
    pub fn match_skills_scoped(
        &self,
        role: AgentRole,
        query: &str,
        is_group_or_external: bool,
        max: usize,
    ) -> Vec<&SkillEntry> {
        const STOPWORDS: &[&str] = &[
            "the", "and", "for", "with", "that", "this", "from", "have", "your", "you", "are",
            "can", "will", "not", "but", "what", "when", "where", "how", "about", "into", "use",
            "using", "please", "help", "want", "need", "make", "give", "get", "some", "more",
        ];
        let role_str = role.as_str();
        let q_lower = query.to_lowercase();
        let q_words: HashSet<&str> = q_lower
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.chars().count() >= 3 && !STOPWORDS.contains(w))
            .collect();

        let has_arabic = query.chars().any(|c| {
            ('\u{0600}'..='\u{06FF}').contains(&c) || ('\u{FB50}'..='\u{FEFF}').contains(&c)
        });

        let mut scored: Vec<(i32, &SkillEntry)> = self
            .platform_skills
            .iter()
            .filter(|s| s.roles.is_empty() || s.roles.iter().any(|r| r == role_str))
            .filter(|s| !(is_group_or_external && s.individual_only))
            .map(|s| {
                let hay = format!("{} {}", s.name.to_lowercase(), s.description.to_lowercase());
                let hay_tokens: HashSet<&str> = hay
                    .split(|c: char| !c.is_alphanumeric())
                    .filter(|w| w.chars().count() >= 3)
                    .collect();
                let mut score = 0i32;
                for w in &q_words {
                    if hay_tokens.contains(w) {
                        score += 4;
                    } else if s.name.to_lowercase().contains(w) {
                        score += 3;
                    }
                }
                if s.name == "arabic-assistant" && has_arabic {
                    score += 20;
                }
                (score, s)
            })
            .filter(|(score, _)| *score > 0)
            .collect();

        scored.sort_by_key(|b| std::cmp::Reverse(b.0));
        scored.into_iter().take(max).map(|(_, s)| s).collect()
    }

    pub fn match_site_pack(&self, query: &str) -> Option<&SitePackEntry> {
        let lower = query.to_lowercase();
        self.site_packs.iter().find(|p| {
            let needle = p.site.to_lowercase();
            // Require domain boundary before the site name (avoid `xaa.com` matching `aa.com`).
            lower.match_indices(&needle).any(|(idx, _)| {
                if idx == 0 {
                    return true;
                }
                let prev = lower[..idx].chars().next_back().unwrap_or(' ');
                !prev.is_alphanumeric() && prev != '-'
            })
        })
    }
}

fn parse_skill_markdown(raw: &str, dir: &Path) -> SkillEntry {
    let fallback_name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown")
        .to_string();

    let mut name = fallback_name;
    let mut description = String::new();
    let mut roles = Vec::new();
    let mut individual_only = false;
    let mut body = raw;

    if let Some(rest) = raw
        .strip_prefix("---\n")
        .or_else(|| raw.strip_prefix("---\r\n"))
        && let Some(end_idx) = rest.find("\n---").or_else(|| rest.find("\r\n---"))
    {
        let fm = &rest[..end_idx];
        let after = &rest[end_idx..];
        body = after
            .trim_start_matches('\r')
            .trim_start_matches('\n')
            .trim_start_matches("---")
            .trim_start_matches('\r')
            .trim_start_matches('\n');
        for line in fm.lines() {
            let trimmed = line.trim();
            if let Some(v) = trimmed.strip_prefix("name:") {
                let cleaned = v.trim().trim_matches('"').trim_matches('\'');
                if !cleaned.is_empty() {
                    name = cleaned.to_string();
                }
            } else if let Some(v) = trimmed.strip_prefix("description:") {
                description = v.trim().trim_matches('"').trim_matches('\'').to_string();
            } else if let Some(v) = trimmed.strip_prefix("primary-agent-roles:") {
                let inner = v.trim().trim_start_matches('[').trim_end_matches(']');
                roles = inner
                    .split(',')
                    .map(|s| s.trim().trim_matches('"').trim_matches('\'').to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            } else if let Some(v) = trimmed.strip_prefix("user-types:") {
                let inner = v.to_lowercase();
                if inner.contains("individual") && !inner.contains("group") {
                    individual_only = true;
                }
            }
        }
    }

    let mut references = Vec::new();
    let refs_dir = dir.join("references");
    if let Ok(entries) = std::fs::read_dir(refs_dir) {
        for e in entries.flatten() {
            if let Some(fname) = e.file_name().to_str() {
                references.push(fname.to_string());
            }
        }
    }
    references.sort();

    let body_preview: String = body.trim().chars().take(1200).collect();

    SkillEntry {
        name,
        description,
        roles,
        individual_only,
        path: dir.join("SKILL.md"),
        references,
        body_preview,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_instinct_skills_and_routes_arabic_and_sites() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../skills");
        assert!(root.is_dir(), "skills dir must exist at {}", root.display());
        let reg = SkillRegistry::load_from_dir(&root);
        assert!(reg.platform_skills.len() >= 25);
        assert!(reg.site_packs.len() >= 15);
        let ar = reg.match_skills(AgentRole::MainAgent, "ازيك يا انو عايز احجز رحلة", 3);
        assert!(ar.iter().any(|s| s.name == "arabic-assistant"));

        let booking = reg.match_site_pack("check prices on booking.com").unwrap();
        assert!(
            booking.summary.contains("Hotel"),
            "INDEX.tsv summary must come from column 2, got: {}",
            booking.summary
        );
        let gtravel = reg.match_site_pack("search google.com/travel").unwrap();
        assert_eq!(gtravel.folder, "google.com-travel");
        assert!(gtravel.dir_path.is_dir());
        assert!(reg.match_site_pack("visit xaa.com today").is_none());
    }
}

/// Installed skill packs take precedence over the checkout. Never discover
/// instructions in the current working directory of an unrelated project.
pub fn default_root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe()
        && let Some(parent) = exe.parent()
    {
        for root in [
            parent.join("skills"),
            parent.join("../skills"),
            parent.join("../../skills"),
        ] {
            if root.join("sites/INDEX.tsv").is_file() && root.join("platform").is_dir() {
                return root;
            }
        }
    }
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../skills")
}
