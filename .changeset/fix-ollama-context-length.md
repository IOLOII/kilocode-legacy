---
"kilo-code": patch
---

Fix Ollama embedder context length and dimension configuration errors

**Issue 1**: The Ollama embedder was incorrectly passing `ollamaNumCtx` as the `dimensions` parameter to Ollama's `/api/embed` endpoint. The `ollamaNumCtx` is for Ollama's chat context length (e.g., 2048 tokens), not embedding vector dimensions.

**Issue 2**: The service factory was incorrectly passing `modelDimension` to `ollamaNumCtx`, which compounded the confusion.

**Fix**:

1. Removed the incorrect `ollamaNumCtx` to `dimensions` mapping in the Ollama embedder constructor - dimensions are now `undefined` for Ollama (letting the model use its default)
2. Corrected the service factory to pass `ollamaOptions.ollamaNumCtx` instead of `modelDimension`
3. Added text length filtering (MAX_ITEM_TOKENS = 8191) to prevent "input length exceeds the context length" errors
