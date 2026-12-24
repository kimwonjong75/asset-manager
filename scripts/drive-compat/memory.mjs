// In-memory Drive protocol. No credentials, requests or contents leave the test.
export function memoryDrive() {
  let serial = 0;
  const files = new Map();
  const writes = [];
  const newId = () => 'mock' + (++serial);
  const put = (meta, body) => {
    const id = meta.id ?? newId();
    const old = files.get(id);
    const version = String(Number(old?.version ?? 0) + 1);
    const createdTime = old?.createdTime ?? new Date(1700000000000 + serial + 1).toISOString();
    const file = { createdTime, trashed: false, parents: ['sandbox'], ...old, ...meta, id, body, version,
      size: String(new TextEncoder().encode(body).length), modifiedTime: new Date(1700000000000 + ++serial).toISOString() };
    files.set(id, file);
    return file;
  };
  const json = (x, status = 200) => new Response(JSON.stringify(x), { status });
  function info(file) {
    const { body: _body, ...meta } = file;
    return meta;
  }
  const fetch = async (input, options = {}) => {
    const { pathname, searchParams: params } = new URL(input);
    const method = options.method ?? 'GET';
    if (pathname.endsWith('/generateIds')) return json({ ids: Array.from({ length: Number(params.get('count') || 1) }, newId) });
    const id = pathname.split('/files/')[1];
    if (method === 'GET' && !id) {
      const q = params.get('q') ?? '';
      const matches = [...q.matchAll(/name (=|contains) '([^']+)'/g)];
      const list = [...files.values()].filter(f => (!q.includes('trashed = false') || !f.trashed) &&
        (!matches.length || matches.some(m => m[1] === '=' ? f.name === m[2] : f.name.startsWith(m[2]))));
      return json({ files: list.map(info), incompleteSearch: false });
    }
    if (method === 'GET') {
      const file = files.get(id);
      if (!file) return json({}, 404);
      return params.get('alt') === 'media' ? new Response(file.body) : json(info(file));
    }
    if (method !== 'PATCH' && method !== 'POST') throw Error('Unexpected operation');
    if (method === 'PATCH' && typeof options.body === 'string') {
      const saved = files.get(id);
      if (!saved?.name.endsWith('.json.pending')) throw Error('Unexpected rename');
      saved.name = JSON.parse(options.body).name;
      writes.push({id,name:saved.name,method});
      return json({id});
    }
    const form = options.body;
    const parts = Object.prototype.toString.call(form)==='[object Blob]' ? (await form.text()).split('--' + form.type.split('boundary=')[1]) : [];
    const part = i => parts[i].slice(parts[i].indexOf('\r\n\r\n')+4,-2);
    const meta = JSON.parse(parts.length ? part(1) : await form.get('metadata').text());
    if (method === 'POST' && meta.id && files.has(meta.id)) return json({},409);
    if (id) meta.id = id;
    const saved = put(meta,parts.length ? part(2) : await form.get('file').text());
    writes.push({ id: saved.id, name: saved.name, method });
    return json(info(saved));
  };
  return { files, writes, put, fetch };
}
