export function memoryArea(initial = {}) {
  let values = structuredClone(initial);
  let failNextSet = false;
  let failNextRemove = false;
  return {
    async get(keys) {
      if (keys === null) return structuredClone(values);
      const result = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) if (key in values) result[key] = structuredClone(values[key]);
      return result;
    },
    async set(items) {
      if (failNextSet) { failNextSet = false; throw new Error("quota"); }
      Object.assign(values, structuredClone(items));
    },
    async remove(keys) { if (failNextRemove) { failNextRemove = false; throw new Error("quota"); } for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; },
    failSet() { failNextSet = true; },
    failRemove() { failNextRemove = true; },
    snapshot() { return structuredClone(values); },
  };
}

export function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
export function sampleBackground(extra = {}) {
  const bytes = Buffer.from("89504e470d0a1a0a00000000", "hex");
  return { id: "test-image", name: "picture.png", width: 1, height: 1,
    bytes: bytes.length, dataUrl: "data:image/png;base64," + bytes.toString("base64"), ...extra };
}
