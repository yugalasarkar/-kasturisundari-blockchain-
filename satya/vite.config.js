import {defineConfig} from 'vite';

export default defineConfig(() => {
  const proxy = {};
  for (const [prefix, setting] of [['/mantra-api','SATYA_MANTRA_PREVIEW_UPSTREAM'], ['/mantra-history','SATYA_MANTRA_HISTORY_UPSTREAM']]) {
    const upstream = process.env[setting];
    if (!upstream) continue;
    const target = new URL(upstream);
    if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.pathname !== '/' ||
        target.username || target.password || target.search || target.hash) {
      throw new Error(setting + ' must be a loopback HTTP URL.');
    }
    proxy[prefix] = { target: target.origin, rewrite: path => path.slice(prefix.length) };
  }
  return {server: {proxy}, preview: {proxy}};
});
