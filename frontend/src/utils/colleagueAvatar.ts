/**
 * The letter a colleague's avatar shows: the first letter or digit of its name, past any leading [tag]
 * prefixes ("[E2E] 第五十轮助手" shows 第, never "["). The name card draws its avatar from this with the same
 * rule the colleague list uses (pages/layout/AppSidebar.tsx), so one colleague has one face.
 */
export function colleagueAvatarInitial(name: string): string {
  return (name.replace(/^(?:\s*\[[^\]]*\])+/, '').match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();
}
