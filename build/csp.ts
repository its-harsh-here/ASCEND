import { createHash } from 'node:crypto';
import type { Plugin } from 'vite';

/**
 * Content-Security-Policy for the production build (#21). GitHub Pages can't send headers, so the policy is a
 * <meta> tag computed at build time:
 *  - every inline <script> in the final index.html is allowed by its sha256, so the pre-paint theme script's
 *    hash can never drift from the file;
 *  - connect-src gets the Supabase origin from VITE_SUPABASE_URL (only when set), so a guest-only build talks
 *    to no backend at all;
 *  - the optional local AI (WebLLM) may load its library from esm.run / jsDelivr and model files from
 *    Hugging Face and GitHub raw; nothing else leaves the origin.
 * Not applied to the dev server (Vite's HMR needs inline scripts and websockets).
 * frame-ancestors can't be set from a <meta> tag; Pages' own headers cover clickjacking.
 */
const WEBLLM_SCRIPT = ['https://esm.run', 'https://cdn.jsdelivr.net'];
const WEBLLM_FETCH = ['https://huggingface.co', 'https://*.huggingface.co', 'https://*.hf.co', 'https://raw.githubusercontent.com'];

export function buildPolicy(inlineScriptHashes: string[], supabaseUrl?: string): string {
  let supabaseOrigin: string[] = [];
  if (supabaseUrl) {
    const u = new URL(supabaseUrl);
    supabaseOrigin = [u.origin];
  }
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", ...inlineScriptHashes.map((h) => `'sha256-${h}'`), "'wasm-unsafe-eval'", ...WEBLLM_SCRIPT],
    // React and Motion set style attributes at runtime; there is no inline <style> or style injection from users.
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'blob:'],
    'font-src': ["'self'", 'data:'],
    'connect-src': ["'self'", ...supabaseOrigin, ...WEBLLM_SCRIPT, ...WEBLLM_FETCH],
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
  };
  return Object.entries(directives).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');
}

/** sha256 (base64) of every inline <script> body — the form CSP hash sources use. */
export function inlineScriptHashes(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    out.push(createHash('sha256').update(m[1], 'utf8').digest('base64'));
  }
  return out;
}

export function cspPlugin(supabaseUrl?: string): Plugin {
  return {
    name: 'ascend-csp',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const policy = buildPolicy(inlineScriptHashes(html), supabaseUrl);
        return html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
      },
    },
  };
}
