import { createHash } from 'node:crypto';
import { buildPolicy, inlineScriptHashes } from '../../build/csp';

describe('Content-Security-Policy (#21)', () => {
  const policy = (url?: string) => Object.fromEntries(buildPolicy(['abc='], url).split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)]));

  it('locks the basics down', () => {
    const p = policy();
    expect(p['default-src']).toEqual(["'self'"]);
    expect(p['object-src']).toEqual(["'none'"]);
    expect(p['base-uri']).toEqual(["'self'"]);
    expect(p['script-src']).toContain("'sha256-abc='");
    expect(p['script-src']).not.toContain("'unsafe-inline'");
    expect(p['script-src']).not.toContain("'unsafe-eval'");
  });

  it('a guest-only build talks to no backend; an accounts build allows exactly its Supabase origin', () => {
    expect(policy()['connect-src'].some((s) => s.includes('supabase'))).toBe(false);
    const p = policy('https://elzeoihdahambhqbfveh.supabase.co/');
    expect(p['connect-src']).toContain('https://elzeoihdahambhqbfveh.supabase.co');
    expect(p['connect-src']).not.toContain('https://*.supabase.co');
  });

  it('hashes every inline script and ignores external ones', () => {
    const html = '<head><script>console.log(1)</script><script type="module" src="/a.js"></script><script>\n  x()\n</script></head>';
    expect(inlineScriptHashes(html)).toHaveLength(2);
    const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('base64');
    expect(inlineScriptHashes(html)).toEqual([sha('console.log(1)'), sha('\n  x()\n')]); // exact bytes, whitespace included
  });
});
