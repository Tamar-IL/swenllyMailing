# FT-2: alternative LLM providers, a shortlist (research only, 2026-12-20)

**Status: information for the founder. Nothing is switched.** The founder chose OpenAI (F-E) in the US region (F-G). Any change needs the founder's decision and counsel review (DPA, INV-AI-2). This is desk research from public vendor pages: no sign-up, no paid call, $0 spent. Every price was read on 2026-12-20, per 1M tokens. Where a figure could not be checked, it says so.

**Bottom line.** There is almost no public Hebrew evidence for the frontier API models. The one reproducible Hebrew benchmark that scores hosted models, **AlephBench** (Israel National NLP Program, snapshot 2026-05-11), covers only 6 models, and none of them is a Claude or current GPT model. **No Hebrew tool-calling benchmark exists for any candidate.** Any choice needs our own paired eval (the doc 20 §15 harness) on the same 98 cases.

## Comparison

| # | Candidate | Hebrew evidence | Tool calling | Price in / out | US region | Data handling |
|---|---|---|---|---|---|---|
| 1 | **Anthropic Claude**: Sonnet 5.5, Opus 5.5, Haiku 5.5 | No benchmark. One informal blog test only (below) | Native; parallel calls; `strict: true` schema; multi-turn | Sonnet $2 / $10; Opus $4 / $20; Haiku $0.10 / $0.50. ×1.1 for US-only inference | Yes (`inference_geo: "us"`) | No training without permission; not retained by default; ZDR through sales; DPA not checked |
| 2 | **Google Gemini API**: 3.8 Flash, Hydrogen/Helium, Neon | AlephBench **88.8**, for the older gemini-2.5-flash only | Native; parallel; `validated` schema mode; thought signatures must be returned | 3.8 Flash $0.75 / $3.75 until 2026-12-31, then $1.50 / $7.50; Hydrogen/Helium $1.50 / $7.50; Neon $3 / $15 | Not verified on the Developer API (Google points to Vertex AI) | Paid tier: not used for training. ZDR or a DPA: Vertex AI |
| 3 | **Mistral Large 4** | No evidence | Native; `parallel_tool_calls`; strict mode not documented | $0.7 / $2.1 (docs) vs $0.5 / $1.5 (FAQ): the vendor's two pages disagree | `api.us.mistral.ai` at ×1.1; which models run there is not verified | Training opt-out; ZDR on request at Mistral's discretion |
| 4 | **Gemma 4 31B-it** (open weights) via Hugging Face Inference Providers | AlephBench **88.1** (#2, above DictaLM) | Native in the model card; support **differs by HF provider** | $0.11–0.20 / $0.32–0.40 depending on provider | Per provider; not verified | HF keeps no bodies, logs up to 30 days, no training; the provider's own policy also applies |
| 5 | **DictaLM 3.0 24B-Thinking** (Hebrew-specialised) | AlephBench **85.2**; beats gemma-3-27B on 4 of 5 of Dicta's Hebrew tasks | Supports tools (vLLM `hermes` parser); no tool benchmark | No serverless provider; a dedicated HF endpoint is about $1.8–2.5/hour (about $1,300–1,800/month always-on) | You choose the cloud | Your own endpoint |
| 6 | **Qwen3.5-397B-A17B** via HF | No evidence for 3.5; the older Qwen3-14B was weak at Hebrew generation | "Tools: Yes" on HF | $0.45–0.50 / $3.00–3.60 | Per provider | As row 4 |
| 7 | **Llama 3.3 70B** via HF (reference) | Older Dicta table figures only | "Tools: Yes" on HF | $0.10 / $0.32 | Per provider | As row 4 |

## Notes
- **Claude.** The tokenizer produces about 30% more tokens for the same text, so compare cost per conversation, not price per token. The only Hebrew data point is a Times of Israel blog post (27 Oct 2026), an informal one-run test on 200 Hebrew WhatsApp messages: Opus 5.5 99.5%, a Gemini model 99%, a GPT Luna model 98%, and GPT-6 Astra 53.5% (all of its errors were in date resolution). It is anecdotal, not a benchmark, but it is the one hint that Astra may have a date weakness worth a case of our own. Switching means a port from the Responses API to the Messages API; the OpenAI-compatible endpoint does not support the US region setting.
- **Gemini.** Gemini 3.8 Flash doubles in price on 2027-01-01. Rate-limit tiers depend on spend. Which current model is best for agent tool use is not verified.
- **Mistral.** The US regional endpoint supports function calling but not the Agents, Batch or Files features. The only Hebrew signal is indirect: DictaLM is built on Mistral-Small.
- **Hugging Face.** Inference Providers pass the provider's price through with no markup, through an OpenAI-compatible Chat Completions router (Responses API support not verified). HF's own guide says strict mode "is not supported by all providers" and that output differs by provider. A 10-tool agent would have to pin one provider and be tested on it. Dedicated Inference Endpoints cost the same per hour whether used or not, so they fit a small SaaS badly.

## Not verified
DPAs for each vendor; Gemini US residency; which models run on Mistral's US endpoint; US hosting for each HF provider; per-model rate limits; the Hebrew quality of Claude, Mistral Large 4 and Qwen3.5.

## If the founder wants a later paid side-by-side (not approved; each needs the cost shown first)
1. **Claude Sonnet 5.5** (with Opus 5.5 as a reference): strict tool schemas, US-only inference, no training on API data. Hebrew is unproven and the token overhead must be measured.
2. **Gemini 3.8 Flash or Hydrogen/Helium**: the only commercial family with a published Hebrew score (on an older model), and low cost. Check the January 2027 price, and Vertex AI for the US region and ZDR.
3. **Gemma 4 31B-it on one pinned HF provider**: the strongest open-weight Hebrew score and cheap. The riskiest on tool-call consistency and data handling.

Sources (vendor pages, read 2026-12-20): platform.claude.com pricing, tool use, data residency and data retention pages; aistudio.google.com pricing, function calling, ZDR and rate-limit pages; docs.mistral.ai pricing, function calling, regional inference and ZDR pages; huggingface.co Inference Providers pricing, security and function-calling guide; the AlephBench dataset (HebArabNlpProject/AlephBench); the Dicta-LM 3.0 paper (arXiv 2602.02104) and the DictaLM-3.0-24B-Thinking model card; the google/gemma-4-31B-it model card.
