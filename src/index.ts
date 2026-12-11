// Public toolchain API for hosts and scripts.
export { compileFile, compileSource, loadModule, writeModule, type CompileResult } from "./compiler/compile.js";
export { formatDiagnostics, Codes, type Diagnostic } from "./compiler/diagnostics.js";
export { createFixtureProvider, fingerprintRequest, type FixtureEntry, type FixtureFile } from "./providers/fixture.js";
export { createOpenAIProvider, readLiveConfiguration, type ResponsesClient } from "./providers/openai.js";
export {
  ERROR_CODES,
  infer,
  validateResponse,
  wireSchema,
  type Contract,
  type DuetoContext,
  type ModelError,
  type ModelErrorCode,
  type ModelProvider,
  type ModelRequest,
  type ProviderResponse,
  type Quote,
  type Result,
  type VariantValue,
} from "./runtime/core.js";
