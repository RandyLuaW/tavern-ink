'use strict';

// Build a read-only migration plan. Array positions are never stable identities.
(() => {
  const at = (root, path) => path.reduce((value, key) => value?.[key], root);
  function stableId(group, item, key) {
    const value = group === 'prompts' ? item?.identifier : item?.uid ?? item?.id ?? key;
    if (typeof value === 'string' && value.trim()) return value;
    if (Number.isSafeInteger(value)) return String(value);
    return null;
  }

  function describe(doc) {
    const root = JSON.parse(doc.raw.replace(/^\uFEFF/, ''));
    const role = root.data ?? root;
    const family = doc.card ? 'card' : doc.preset ? 'preset' : doc.pack ? 'pack' : 'book';
    const owner = doc.card ? [role.name, role.creator] : [];
    const counts = new Map(), byKey = new Map();

    function identity({path, source, bookField, secondaryName}) {
      const group = path.at(-3);
      if (group === 'entries' || group === 'prompts') {
        const collection = at(root, path.slice(0,-2));
        const fallback = key => Array.isArray(collection) ? undefined : key;
        // Count even skipped markers and empty entries. A duplicate ID may
        // otherwise silently migrate a draft to a newly enabled entry.
        if (!counts.has(collection)) {
          const tally = new Map();
          for (const [key, entry] of Object.entries(collection)) {
            const id = stableId(group, entry, fallback(key));
            tally.set(id, (tally.get(id) || 0) + 1);
          }
          counts.set(collection, tally);
        }
        const key = path.at(-2), entry = collection[key];
        const id = stableId(group, entry, fallback(key));
        // A standard title may switch between comment and name on conversion.
        // Never let a title compete with its entry's content or a second name.
        const field = bookField ? (secondaryName ? 'secondaryName' : 'title') : 'content';
        const context = group === 'prompts'
          ? [entry.name, entry.role]
          : [field === 'title' ? null : entry.comment || entry.name, entry.key ?? entry.keys ?? [], entry.keysecondary ?? entry.secondary_keys ?? []];
        return {key: JSON.stringify([family, group, id, field]), context: JSON.stringify(context),
          uncertain: id === null || counts.get(collection).get(id) !== 1};
      }
      if (path.at(-2) === 'alternate_greetings' || path.at(-2) === 'group_only_greetings') {
        return {key: JSON.stringify([family, path.at(-2), source])};
      }
      const field = doc.card && path[0] === 'data' ? path.slice(1) : path;
      return {key: JSON.stringify([family, 'field', field])};
    }

    const rows = doc.rows.map((row, index) => {
      const item = identity(row);
      byKey.set(item.key, byKey.has(item.key) ? null : index);
      return item;
    });
    return {rows, byKey, owner};
  }

  function ownerConflict(a,b) {
    return a.some((value,i) => (value || b[i]) && value !== b[i]);
  }

  function plan(oldDoc, newDoc, Ink, references) {
    const old = describe(oldDoc), next = describe(newDoc);
    const matches = [], changed = [], added = [], removed = [], ambiguous = [];
    const conflict = ownerConflict(old.owner,next.owner);
    next.rows.forEach(({key, context, uncertain}, index) => {
      const oldIndex = old.byKey.get(key);
      if (uncertain || next.byKey.get(key) === null || oldIndex === null) {
        ambiguous.push(index);
      } else if (oldIndex === undefined) {
        added.push(index);
      } else if (conflict || old.rows[oldIndex].uncertain || old.rows[oldIndex].context !== context || oldDoc.rows[oldIndex].error) {
        if(!conflict&&!old.rows[oldIndex].uncertain)references?.set(index,oldIndex);
        ambiguous.push(index);
      } else {
        const before = oldDoc.rows[oldIndex], after = newDoc.rows[index];
        if (before.source !== after.source) {
          changed.push({oldIndex, index});
        } else if (!before.locked && !after.locked && !after.draft && typeof before.draft === 'string' &&
                   before.draft !== before.source && !Ink.check(after.source, before.draft)) {
          matches.push({oldIndex, index});
        }
      }
    });
    old.rows.forEach(({key}, index) => {
      if (!next.byKey.has(key)) removed.push(index);
    });
    return {matches, changed, added, removed, ambiguous, ...(conflict ? {ownerConflict:true} : {})};
  }

  // Names identify candidate families only. Always compare against the highest
  // version of the chosen family, even when an older draft was edited last.
  function candidate(versions,file,kind) {
    const group=k=>k==='角色卡与内嵌世界书'?'角色卡':k;
    const found=versions.find(v=>!v.demo && v.file.toLowerCase()===file.toLowerCase() && group(v.kind)===group(kind));
    return found && versions.filter(v=>v.family===found.family).reduce((a,b)=>a.version>b.version?a:b);
  }
  const api = {plan,candidate};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Reuse = api;
})();
