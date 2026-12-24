/* Atria UI · provider catalog */
'use strict';

// One catalog for the provider gallery and the provider picker of a connection.
// `keyFrom` is where the user gets a key; `model` is only pre-filled when the
// name is stable — everything else is picked from the server's live catalog.
const CONN_TEMPLATES = {
  'atria':      { label: t('Atria — Messages API'),     base: 'https://api.atria-asi.ai',                                kind: 'anthropic', mark: 'At', group: 'main', model: 'Atria-Dawn-Preview' },
  'openai':     { label: 'OpenAI',                   base: 'https://api.openai.com/v1',                               kind: 'openai',    mark: 'Oa', group: 'main', keyFrom: 'platform.openai.com' },
  'claude':     { label: 'Anthropic (Claude)',       base: 'https://api.anthropic.com',                               kind: 'anthropic', mark: 'An', group: 'main', keyFrom: 'console.anthropic.com' },
  'gemini':     { label: 'Google Gemini',            base: 'https://generativelanguage.googleapis.com/v1beta/openai', kind: 'openai',    mark: 'Ge', group: 'main', keyFrom: 'aistudio.google.com' },
  'deepseek':   { label: 'DeepSeek',                 base: 'https://api.deepseek.com/v1',                             kind: 'openai',    mark: 'Ds', group: 'main', keyFrom: 'platform.deepseek.com' },
  'openrouter': { label: 'OpenRouter',               base: 'https://openrouter.ai/api/v1',                            kind: 'openai',    mark: 'Or', group: 'main', keyFrom: 'openrouter.ai' },
  'ollama':     { label: 'Ollama',                   base: 'http://localhost:11434/v1',                               kind: 'openai',    mark: 'Ol', group: 'local' },
  'lmstudio':   { label: 'LM Studio',                base: 'http://localhost:1234/v1',                                kind: 'openai',    mark: 'Lm', group: 'local' },
  'atria-cc':   { label: t('Atria — Chat Completions'), base: 'https://api.atria-asi.ai',                                kind: 'openai',    mark: 'At', model: 'Atria-Dawn-Preview' },
  'groq':       { label: 'Groq',                     base: 'https://api.groq.com/openai/v1',                          kind: 'openai',    mark: 'Gq', keyFrom: 'console.groq.com' },
  'xai':        { label: 'xAI (Grok)',               base: 'https://api.x.ai/v1',                                     kind: 'openai',    mark: 'xA', keyFrom: 'console.x.ai' },
  'mistral':    { label: 'Mistral',                  base: 'https://api.mistral.ai/v1',                               kind: 'openai',    mark: 'Mi', keyFrom: 'console.mistral.ai' },
  'kimi':       { label: 'Kimi (Moonshot)',          base: 'https://api.moonshot.ai/v1',                              kind: 'openai',    mark: 'Ki', keyFrom: 'platform.moonshot.ai' },
  'zai':        { label: 'Z.AI (GLM)',               base: 'https://api.z.ai/api/paas/v4',                            kind: 'openai',    mark: 'Za', keyFrom: 'z.ai' },
  'cerebras':   { label: 'Cerebras',                 base: 'https://api.cerebras.ai/v1',                              kind: 'openai',    mark: 'Ce', keyFrom: 'cloud.cerebras.ai' },
  'sambanova':  { label: 'SambaNova',                base: 'https://api.sambanova.ai/v1',                             kind: 'openai',    mark: 'Sn', keyFrom: 'cloud.sambanova.ai' },
  'together':   { label: 'Together AI',              base: 'https://api.together.xyz/v1',                             kind: 'openai',    mark: 'To', keyFrom: 'api.together.ai' },
  'fireworks':  { label: 'Fireworks AI',             base: 'https://api.fireworks.ai/inference/v1',                   kind: 'openai',    mark: 'Fw', keyFrom: 'fireworks.ai' },
  'hyperbolic': { label: 'Hyperbolic',               base: 'https://api.hyperbolic.xyz/v1',                           kind: 'openai',    mark: 'Hy', keyFrom: 'app.hyperbolic.xyz' },
  'nvidia':     { label: 'NVIDIA NIM',               base: 'https://integrate.api.nvidia.com/v1',                     kind: 'openai',    mark: 'Nv', keyFrom: 'build.nvidia.com' },
  'github':     { label: 'GitHub Models',            base: 'https://models.github.ai/inference',                      kind: 'openai',    mark: 'Gh', keyFrom: 'github.com/settings/tokens' },
  'perplexity': { label: 'Perplexity (Sonar)',       base: 'https://api.perplexity.ai/chat/completions',              kind: 'openai',    mark: 'Px', keyFrom: 'perplexity.ai' },
  'siliconflow':{ label: 'SiliconFlow',              base: 'https://api.siliconflow.com/v1',                          kind: 'openai',    mark: 'Sf', keyFrom: 'cloud.siliconflow.com' },
  'opencode':   { label: 'OpenCode Zen',             base: 'https://opencode.ai/zen/v1',                              kind: 'openai',    mark: 'Oc', keyFrom: 'opencode.ai' },
  'opencode-cc':{ label: 'OpenCode Zen — Claude',    base: 'https://opencode.ai/zen',                                 kind: 'anthropic', mark: 'Oc', keyFrom: 'opencode.ai' },
  'apmix':      { label: 'ApMix — Messages API',     base: 'https://api.apmix.ai',                                    kind: 'anthropic', mark: 'Ap' },
  'apmix-cc':   { label: 'ApMix — Chat Completions', base: 'https://api.apmix.ai/v1',                                 kind: 'openai',    mark: 'Ap' },
  'deepseek-web': { label: t('DeepSeek — web account'),     base: 'https://chat.deepseek.com',                               kind: 'deepseek_web', mark: 'Dw' },
  'custom':     { label: t('Custom'),                   base: '',                                                        kind: 'openai',    mark: '＋', group: 'own' },
  'omniroute':  { label: 'OmniRoute',                base: 'http://localhost:20128/v1',                               kind: 'openai',    mark: 'Om', group: 'own' },
};
