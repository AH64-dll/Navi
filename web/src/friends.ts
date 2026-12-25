// Only parse a message the user typed in Chat. A matched request opens an
// editable draft in Friends. Sending or accepting still takes a separate click.
export type FriendDraft = { name?: string; text?: string; code?: string; invite?: boolean };

export function friendDraft(input: string): FriendDraft | null {
  const code = input.match(/\bac1_[a-zA-Z0-9_-]+/);
  if (code) return { code: code[0] };
  const invite = input.match(/^(?:please )?invite (.{1,64}?)?(?: to connect| to chat)?[.!]?$/i);
  if (invite) return { name: invite[1], invite: true };
  const ask = input.match(/^(?:please )?(?:ask|tell|message) (.{1,64}?)(?:['’]s bot\b|:)[,: ]*([\s\S]+)$/i);
  if (ask) return { name: ask[1].trim(), text: ask[2].trim() };
  if (/^(?:connect|invite|friends|connect (?:a |my )?(?:bot|friend))$/i.test(input))
    return {};
  return null;
}

export function relayOrigin(code: string): string {
  try {
    const decoded = JSON.parse(atob(code.trim().slice(4).replace(/-/g, "+").replace(/_/g, "/")));
    return new URL(decoded.hub_url).origin;
  } catch { return ""; }
}
