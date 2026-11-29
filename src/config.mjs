import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Built-in provider presets matching aura-apis's Observer configuration plus
 * fast fallbacks backed by ~/.aura/keys.json.
 */
export const PRESETS = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    api: 'openai',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    envKey: 'GOOGLE_API_KEY',
  },
  {
    id: 'groq',
    name: 'Groq',
    api: 'openai',
    endpoint: 'https://api.groq.com/openai/v1',
    model: 'llama-3.3-70b-versatile',
    envKey: 'GROQ_API_KEY',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    api: 'openai',
    endpoint: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    envKey: 'DEEPSEEK_API_KEY',
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    api: 'openai',
    endpoint: 'https://integrate.api.nvidia.com/v1',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    envKey: 'NVIDIA_API_KEY',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    api: 'openai',
    endpoint: 'https://openrouter.ai/api/v1',
    model: 'openrouter/auto',
    envKey: 'OPENROUTER_API_KEY',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Workers AI',
    api: 'openai',
    endpoint: '',
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    envKey: 'CLOUDFLARE_API_TOKEN',
    baseUrlEnv: 'CLOUDFLARE_BASE_URL',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    api: 'openai',
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    envKey: 'OPENAI_API_KEY',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    api: 'anthropic',
    endpoint: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-5-5',
    envKey: 'ANTHROPIC_API_KEY',
  },
  {
    id: 'lmstudio',
    name: 'LM Studio',
    api: 'openai',
    endpoint: 'http://127.0.0.1:1234/v1',
    model: 'local-model',
    envKey: null,
    baseUrlEnv: 'LMSTUDIO_BASE_URL',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    api: 'openai',
    endpoint: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    envKey: null,
    baseUrlEnv: 'OLLAMA_BASE_URL',
  },
];

export function defaultPaths(home = os.homedir()) {
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const xdgState = process.env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  const auraHome = process.env.AURA_HOME || path.join(home, '.aura');
  return {
    observerToml: path.join(xdgConfig, 'aura-apis', 'observer.toml'),
    observerLog: path.join(xdgState, 'aura-apis', 'observer.log'),
    panesDir: path.join(xdgConfig, 'aura-apis', 'panes'),
    keysJson: path.join(auraHome, 'keys.json'),
    tokenLog: path.join(auraHome, 'token-log.jsonl'),
    contextMetrics: path.join(auraHome, 'context-metrics.jsonl'),
    apisBin: path.join(home, '.local', 'libexec', 'aura-apis', 'apis'),
  };
}

/** Parse flat key = "value" / bool TOML lines used by observer.toml. */
export function parseSimpleToml(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('[')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if (v === 'true') out[k] = true;
    else if (v === 'false') out[k] = false;
    else if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      out[k] = v.slice(1, -1);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function loadKeysJson(keysPath = defaultPaths().keysJson) {
  try {
    if (!fs.existsSync(keysPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(keysPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeOpenAiBase(url) {
  const trimmed = String(url ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return /\/v\d+(?:\/openai)?$/i.test(trimmed) || trimmed.endsWith('/ai/v1')
    ? trimmed
    : `${trimmed}/v1`;
}

/** Load Observer provider config from observer.toml, falling back to keys.json. */
export function loadObserverConfig(paths = defaultPaths()) {
  const keys = loadKeysJson(paths.keysJson);
  let toml = {};
  try {
    if (fs.existsSync(paths.observerToml)) {
      toml = parseSimpleToml(fs.readFileSync(paths.observerToml, 'utf8'));
    }
  } catch {
    toml = {};
  }

  const providerName = String(toml.provider || 'Google Gemini');
  const preset = PRESETS.find((p) => p.name.toLowerCase() === providerName.toLowerCase()) ?? PRESETS[0];
  const endpoint = String(toml.endpoint || preset.endpoint);
  const model = String(toml.model || preset.model);
  let apiKey = String(toml.api_key || '').trim();
  if (!apiKey && preset.envKey) {
    apiKey = String(keys[preset.envKey] || process.env[preset.envKey] || '').trim();
  }

  return {
    enabled: Boolean(toml.enabled ?? true),
    provider: providerName,
    api: preset.api,
    endpoint,
    model,
    apiKey,
    keys,
  };
}

/** Switch Observer's active preset/model in-memory using keys.json credentials. */
export function switchObserverTarget(current, spec) {
  const raw = spec.trim();
  if (!raw) return { ok: false, error: 'Specify a provider or model (e.g. groq, lmstudio, deepseek, gemini).' };

  const slashIdx = raw.indexOf('/');
  const head = (slashIdx > 0 ? raw.slice(0, slashIdx) : raw).toLowerCase();
  const preset = PRESETS.find((p) => p.id === head || p.name.toLowerCase() === raw.toLowerCase());

  if (preset) {
    const keys = current.keys ?? {};
    let endpoint = preset.endpoint;
    if (preset.baseUrlEnv) {
      const customBase = String(keys[preset.baseUrlEnv] || process.env[preset.baseUrlEnv] || '').trim();
      if (customBase) {
        endpoint = preset.id === 'lmstudio' || preset.id === 'ollama'
          ? normalizeOpenAiBase(customBase)
          : customBase.replace(/\/+$/, '');
      }
    }
    if (!endpoint) {
      return { ok: false, error: `${preset.name} requires ${preset.baseUrlEnv} in ~/.aura/keys.json.` };
    }
    const apiKey = preset.envKey
      ? String(keys[preset.envKey] || process.env[preset.envKey] || '').trim()
      : '';
    if (preset.envKey && !apiKey) {
      return { ok: false, error: `Missing ${preset.envKey} in ~/.aura/keys.json or env.` };
    }
    const model = slashIdx > 0 ? raw.slice(slashIdx + 1) : preset.model;
    return {
      ok: true,
      config: {
        ...current,
        provider: preset.name,
        api: preset.api,
        endpoint,
        model,
        apiKey,
      },
    };
  }

  return {
    ok: true,
    config: {
      ...current,
      model: raw,
    },
  };
}
