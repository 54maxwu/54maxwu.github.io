const GUNS = new Set(['ak47','m4a1','awm','mp5','m870','deagle','whiz','explosion','explosion2']);
export function soundPriority(name, distance, local) {
  if (local) return 10;
  const base = GUNS.has(name) ? 7 : name.startsWith('step') ? 5 : 3;
  return base - Math.min(2, distance / 50);
}
export function voiceVictim(active, priority) {
  let index = -1, lowest = priority;
  for (let i = 0; i < active.length; i++) {
    if ((active[i].soundPriority ?? 0) <= lowest) {
      if (index >= 0 && active[i].soundPriority === lowest) continue;
      lowest = active[i].soundPriority ?? 0; index = i;
    }
  }
  return index;
}
