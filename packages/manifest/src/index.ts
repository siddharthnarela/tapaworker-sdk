export * from "./generated/manifest.js";
export {
  MANIFEST_FILENAME,
  validateManifest,
  validateManifestText,
  validateManifestFile,
  validateAgainst,
  jsonSchemaAjv,
  didYouMean,
  type ManifestIssue,
  type Severity,
  type ValidationResult,
  type ValidateOptions,
} from "./validate.js";
export { resolveManifest, type ResolvedManifest, type ConfigEntryResolved, type ResolveOptions } from "./resolve.js";
export { findProjectRoot, detectLanguage, loadProject, type LoadedProject, type Language } from "./project.js";
export { generateDocs } from "./docs.js";
export { formatIssue, codeFrame } from "./format.js";
export { parseSource, pointerToPath, pathToPointer, type ParsedSource, type PathSegment, type SourcePosition } from "./source.js";
export {
  specDir,
  specVersion,
  manifestJsonSchema,
  invokeRequestSchema,
  invokeResponseSchema,
  describeSchema,
  platformGatewaySchema,
  permissionVocabulary,
  registrySupportedPermissions,
  errorCodes,
  SUPPORTED_SCHEMA_VERSIONS,
  EFFECT_ORDER,
  RISK_ORDER,
  type PermissionInfo,
  type ErrorCodeInfo,
  type Effect,
  type Risk,
} from "./spec.js";
