// 只允许项目快照中有相同版本的本机副本。旧电脑摘录没有编号，只接受唯一的内容指纹。
export function questionNotes(notes, members, local) {
  const byName = new Map(), byVersion = new Map(), seen = new Set();
  for (const note of notes) {
    byName.set(note.name, note);
    const version = note.version;
    byVersion.set(version, byVersion.has(version) ? null : note);
  }
  const result = [];
  for (const doc of members) {
    if (!doc.version) continue;
    const note = local ? byName.get(doc.name) : byVersion.get(doc.version);
    if (!note || note.version !== doc.version || seen.has(note.id)) continue;
    if (doc.magpieId && doc.magpieId !== note.magpieId) continue;
    seen.add(note.id);
    result.push(note);
  }
  return result;
}
