//! Agent Connector Peer Hub — Transport-Neutral WebSocket Relay, 6 Safety Rules & 8-Turn Breaker.

pub mod db;
pub mod mock;
pub mod safety;
pub mod service;
pub mod splitter;
pub mod state;
pub mod ws;

pub fn crate_ready() -> bool {
    true
}
pub mod pair;
