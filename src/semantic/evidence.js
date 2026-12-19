// 附件、同步副本和同一网址的摘录不单独充当第二份证据。
export function independentSources(note,other){
  return !note.trash&&!other.trash&&!note.sourceId&&!other.sourceId&&
    !note.magpieDocument&&!other.magpieDocument&&other.name!==note.name&&
    !(note.id&&other.id===note.id)&&!(note.magpieId&&other.magpieId===note.magpieId)&&
    !(note.sourceGroup&&note.sourceGroup===other.sourceGroup)&&
    !(note.source&&/^https?:\/\//i.test(note.source)&&note.source===other.source)&&
    other.replica!==note.name&&note.replica!==other.name&&
    !(other.version&&other.version===note.version)&&!note.dismissed?.includes(other.id)&&
    !other.dismissed?.includes(note.id)&&note.body.trim()!==other.body.trim();
}
