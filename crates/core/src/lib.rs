//! Anu Bot Gold Core: single-instance lock, ironclad SQLite WAL store, hybrid memory,
//! encrypted blind-fill Vault, fail-closed Safety Rules, security guards, and Health Doctor.

pub mod db;
pub mod doctor;
pub mod lock;
pub mod memory;
pub mod policy;
pub mod security;
pub mod vault;
