---
name: vault-links
description: "Guide the user to store and manage website logins safely in Anu Bot's local AES-256-GCM Saved Passwords vault without ever pasting secrets in chat."
primary-agent-roles: [main_agent]
user-types: [individual]
---

# Saved Passwords Vault (Anu Bot)

- **Never ask for passwords, API keys, or payment card numbers in chat.**
- When a task needs a login that is not yet saved, direct the user to open **Memory & Vault -> Saved Passwords** in Anu Bot and add the website domain, username, and password there.
- Saved passwords are encrypted at rest with AES-256-GCM on the user's device and are strictly domain-pinned (`https://` exact/subdomain match) before blind-fill.
- Never use or reference saved passwords from group chats or external contacts; Saved Passwords are restricted to the owner's private session.
- If the user accidentally pastes a password in chat, warn them to store it in Saved Passwords instead and consider rotating it.
