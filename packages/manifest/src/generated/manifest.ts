/* eslint-disable */
/**
 * GENERATED from spec/manifest.schema.json by scripts/gen-types.mjs. Do not edit by hand:
 * run `npm run sync-spec && npm run gen-types` in packages/manifest.
 */

/**
 * Describes one TapAworker resource: a capability (tool, integration, skill, workflow, data connector, knowledge processor, policy, role, voice or packaged Worker) that Workers use. This schema covers the structural rules. Cross-field rules (permission union, network allowlist, workflow step references, ...) are listed in SPEC.md under 'Semantic rules' and are checked by every validator after this schema passes.
 */
export type ResourceManifest = {
  [k: string]: unknown;
} & {
  /**
   * Version of the manifest format. Spec 1.12 validators accept "1.0" to "1.12" (an older manifest is always a valid newer one). Use "1.2" when an action sets background, "1.3" for results, "1.4" for evals, "1.5" for a policy, "1.6" for a role, "1.7" for a voice (or a role that names one), "1.8" for a packaged Worker, "1.9" for an action's effect or evals that check tool calls, "1.10" for a role's lists, "1.11" for connects_to and "1.12" for a role's helpers. Always in quotes.
   */
  schema_version:
    "1.0" | "1.1" | "1.2" | "1.3" | "1.4" | "1.5" | "1.6" | "1.7" | "1.8" | "1.9" | "1.10" | "1.11" | "1.12";
  /**
   * Globally unique resource id in the registry. Lowercase letters, digits and hyphens; starts with a letter; 3-63 characters. Never changes once published.
   */
  id: string;
  /**
   * Human-readable name shown in the Silo catalogue and to workspace admins.
   */
  name: string;
  /**
   * What the resource does and when a Worker should use it. Plain text.
   */
  description: string;
  /**
   * Semantic version (semver 2.0.0) of this release. A published version is immutable.
   */
  version: string;
  /**
   * Kind of resource. Selects the per-type rules (see SPEC.md).
   */
  type:
    | "tool"
    | "integration"
    | "skill"
    | "workflow"
    | "data_connector"
    | "knowledge_processor"
    | "policy"
    | "role"
    | "voice"
    | "worker";
  /**
   * Who maintains the resource.
   */
  author: {
    /**
     * Person or organisation name.
     */
    name: string;
    /**
     * Contact email for reviewers and users.
     */
    email?: string;
    /**
     * Author website.
     */
    url?: string;
  };
  /**
   * SPDX license expression (e.g. "Apache-2.0", "MIT") or "proprietary".
   */
  license: string;
  runtime?: Runtime;
  /**
   * Operations the resource exposes to Workers. Required (at least one) for every type except a content-only skill.
   */
  actions?: Action[];
  /**
   * Every permission the resource can use: exactly the union of its actions' permissions. Values come from spec/permissions.yaml.
   */
  permissions: Permission[];
  /**
   * Outbound network policy. There is no internet access by default; any internet.* permission requires a non-empty allow list.
   */
  network?: {
    /**
     * Hostnames the resource may call. Exact hosts ("api.example.com") or one leading wildcard label ("*.example.com", which matches subdomains but not example.com itself). No IPs, ports, schemes or a bare "*".
     */
    allow?: string[];
  };
  /**
   * Values the workspace supplies when it installs the resource. Non-secret values arrive in the invocation's `config`; secret values arrive in `secrets` (KMS-encrypted at rest, never logged).
   */
  configuration?: {
    /**
     * Values that must be present for any action to run (missing -> CONFIG_MISSING).
     */
    required?: ConfigEntry[];
    /**
     * Values the resource can work without.
     */
    optional?: ConfigEntry[];
  };
  /**
   * Spec 1.11: the outside system this resource connects to with the business's own account. Before a business hires a Worker that uses the resource, it reads the system's name, its web addresses (network.allow) and the keys it needs (configuration).
   */
  connects_to?: {
    /**
     * The system's own name, for example "Freshdesk".
     */
    name: string;
    /**
     * The system's public website, so the business can recognise it.
     */
    website: string;
  };
  /**
   * How the resource authenticates with its upstream service. api_key and basic credentials are ordinary secret configuration entries; for oauth2 the platform runs the OAuth flow and injects the access token as the secret `oauth_access_token`.
   */
  auth?: {
    type: "none" | "api_key" | "oauth2" | "basic";
    /**
     * OAuth 2.0 settings. Required when type is oauth2, forbidden otherwise.
     */
    oauth2?: {
      /**
       * Provider key known to the platform (e.g. google, microsoft, hubspot) or "custom".
       */
      provider: string;
      /**
       * OAuth scopes to request. Request the fewest that work.
       */
      scopes: string[];
      /**
       * Authorization endpoint (required for provider "custom").
       */
      authorize_url?: string;
      /**
       * Token endpoint (required for provider "custom").
       */
      token_url?: string;
    };
  };
  /**
   * Code dependencies and other resources this one uses.
   */
  dependencies?: {
    /**
     * Dependency file, relative to the project root. Python: requirements.txt or pyproject.toml; TypeScript: package.json.
     */
    file?: "requirements.txt" | "pyproject.toml" | "package.json";
    /**
     * Other registry resources this resource (usually a workflow) invokes.
     */
    resources?: {
      /**
       * Resource id.
       */
      id: string;
      /**
       * Semver range (npm-style subset: 1.2.3, ^1.2.3, ~1.2.3, >=1.0.0 <2.0.0, 1.x, *, joined with ||).
       */
      version: string;
    }[];
  };
  /**
   * Runtime limits. Hard caps are enforced by the platform; the SDKs enforce the timeout locally.
   */
  execution?: {
    /**
     * Default per-invocation timeout. Actions may set a lower one. Spec 1.12: over 300, up to 900.
     */
    timeout_seconds?: number;
    /**
     * Memory for one invocation.
     */
    memory_mb?: number;
    /**
     * How the platform retries a failed invocation. Only errors marked retryable on idempotent actions are retried.
     */
    retries?: {
      max?: number;
      backoff?: "none" | "fixed" | "exponential";
    };
  };
  /**
   * Where the resource's tests live.
   */
  tests?: {
    /**
     * A path relative to the project root. No absolute paths, no '..' segments.
     */
    directory?: string;
  };
  /**
   * Documentation shipped with the resource.
   */
  docs?: {
    /**
     * A path relative to the project root. No absolute paths, no '..' segments.
     */
    readme?: string;
  };
  /**
   * Catalogue metadata used for search and display.
   */
  metadata?: {
    /**
     * Catalogue categories (e.g. crm, calendar, research, data, communication).
     *
     * @maxItems 5
     */
    categories?: string[];
    /**
     * Free-form search tags.
     *
     * @maxItems 20
     */
    tags?: string[];
    homepage?: string;
    repository?: string;
    /**
     * Relative path to an SVG/PNG in the project, or an https URL.
     */
    icon?: string;
  };
  /**
   * skill only: path to a Markdown file (e.g. SKILL.md) with the instructions a Worker follows. Required for a content-only skill.
   */
  instructions?: RelativePath;
  /**
   * workflow only: the steps the workflow's `run` action executes, in order.
   *
   * @minItems 1
   */
  steps?: [WorkflowStep, ...WorkflowStep[]];
  /**
   * Spec 1.4: quality tests the platform runs with a Worker that has this resource (a content-only skill, a policy, a role or a packaged Worker needs at least 3 to be published). Each is a short conversation and what the Worker's replies must or must not contain.
   *
   * @maxItems 20
   */
  evals?: EvalCase[];
  /**
   * Spec 1.5: what a policy resource adds to a Worker. Policies only restrict: a rule blocks a tool call or requires a person's approval, never allows more than the Worker already may.
   */
  policy?: {
    /**
     * What the Worker reads: the rule in plain words (added to the Worker's instructions).
     */
    summary: string;
    rules?: Rules;
  };
  role?: Role;
  /**
   * Spec 1.7: a voice for phone Workers. Only ElevenLabs default voices and Voice Library voices are accepted, never a voice cloned for this resource; the platform checks it and reads the samples aloud before review.
   */
  voice?: {
    provider: "elevenlabs";
    /**
     * The ElevenLabs voice id.
     */
    voice_id: string;
    /**
     * A model fast enough for live calls (default eleven_flash_v2_5).
     */
    model?: "eleven_flash_v2_5" | "eleven_turbo_v2_5";
    languages: Languages;
    settings?: Settings;
    samples?: Samples;
  };
  /**
   * Spec 1.8: a packaged Worker: a role plus the skills, policies and voice it brings along, published and reviewed as one. Bundled parts become resources named <worker>__<part> that follow the Worker's state (publish, deprecate, yank).
   */
  worker?: {
    /**
     * One or two sentences for the catalogue: what this Worker does for a business.
     */
    pitch: string;
    role: Role;
    /**
     * Skills bundled with the Worker (each instructions file is in docs/, in the platform's skill format).
     *
     * @maxItems 5
     */
    skills?: {
      id: PartId;
      name: string;
      description: string;
      /**
       * A file in docs/, e.g. QUOTE_FOLLOW_UP.md.
       */
      instructions: string;
    }[];
    /**
     * Policies bundled with the Worker (they only restrict).
     *
     * @maxItems 5
     */
    policies?: {
      id: PartId;
      name: string;
      /**
       * What the Worker reads: the rule in plain words (added to the Worker's instructions).
       */
      summary: string;
      rules?: Rules;
    }[];
    /**
     * A voice bundled with the Worker (ElevenLabs default or Voice Library voices only). It becomes the role's voice; then role.voice is not allowed.
     */
    voice?: {
      id: PartId;
      name: string;
      provider: "elevenlabs";
      /**
       * The ElevenLabs voice id.
       */
      voice_id: string;
      /**
       * A model fast enough for live calls (default eleven_flash_v2_5).
       */
      model?: "eleven_flash_v2_5" | "eleven_turbo_v2_5";
      languages: Languages;
      settings?: Settings;
      samples?: Samples;
    };
  };
  /**
   * Spec 1.3: result types this resource defines. The Manager can ask a Worker for one of them as a task's deliverable in workspaces where this resource is approved; the hand-in must validate against its schema.
   *
   * @maxItems 10
   */
  results?: ResultType[];
  /**
   * knowledge_processor only: MIME types the processor accepts ("text/plain", "application/pdf", "text/*").
   *
   * @minItems 1
   */
  accepts?: [string, ...string[]];
  /**
   * knowledge_processor only: what the `process` action returns.
   *
   * @minItems 1
   */
  produces?: ["chunks" | "facts" | "metadata", ...("chunks" | "facts" | "metadata")[]];
  /**
   * This interface was referenced by `undefined`'s JSON-Schema definition
   * via the `patternProperty` "^x-".
   */
  [k: string]: unknown;
};
/**
 * Language, language version and entry point of the code. Required unless the resource is a content-only skill (type skill with no actions).
 */
export type Runtime = {
  [k: string]: unknown;
} & {
  /**
   * Implementation language.
   */
  language: "python" | "typescript";
  /**
   * Language runtime version: Python "3.11" | "3.12" | "3.13"; Node.js "20" | "22".
   */
  version: string;
  /**
   * Entry module relative to the project root (e.g. src/resource.py, src/index.ts).
   */
  entry: string;
  /**
   * Name of the exported Resource object. Default: "resource" (Python), "default" (TypeScript).
   */
  export?: string;
};
/**
 * A path relative to the project root. No absolute paths, no '..' segments.
 *
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "relativePath".
 */
export type RelativePath = string;
/**
 * A permission name from spec/permissions.yaml ("<area>.<verb>"). Membership in the vocabulary is a semantic rule (unknown_permission).
 *
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "permission".
 */
export type Permission = string;
/**
 * A condition on the call's facts (tool arguments, lead, call, unit). Unknown facts never match a positive comparison. No regular expressions.
 *
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "policyCondition".
 */
export type PolicyCondition =
  | {
      /**
       * @minItems 1
       * @maxItems 10
       */
      all: [PolicyCondition, ...PolicyCondition[]];
    }
  | {
      /**
       * @minItems 1
       * @maxItems 10
       */
      any: [PolicyCondition, ...PolicyCondition[]];
    }
  | {
      not: PolicyCondition;
    }
  | {
      field: string;
      op:
        | "eq"
        | "ne"
        | "in"
        | "not_in"
        | "gt"
        | "gte"
        | "lt"
        | "lte"
        | "contains"
        | "exists"
        | "missing"
        | "truthy"
        | "falsy";
      value?: unknown;
    };
/**
 * Checks on the Worker's tool calls. The most restrictive verdict of all the Worker's policies wins.
 *
 * @maxItems 20
 */
export type Rules = PolicyRule[];
/**
 * Skills added to the base's (built-in or published ids).
 *
 * @maxItems 10
 */
export type RoleRefs = string[];
/**
 * Policies added to the base's (they only restrict).
 *
 * @maxItems 10
 */
export type RoleRefs1 = string[];
/**
 * Low-risk tools added to the base's: research, drafting, analysis or internal notes; no channels or integrations.
 *
 * @maxItems 10
 */
export type RoleRefs2 = string[];
/**
 * A field's or stage's key. It never changes: versions are matched on it.
 *
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "recordKey".
 */
export type RecordKey = string;
/**
 * ISO 639-1 codes the voice is meant for; the first is the default.
 *
 * @minItems 1
 * @maxItems 10
 */
export type Languages = [string, ...string[]];
/**
 * Lines the platform reads aloud with this voice for the reviewer (1-5).
 *
 * @minItems 1
 * @maxItems 5
 */
export type Samples = [string, ...string[]];
/**
 * A bundled part's id inside the Worker (the platform names it <worker>__<part>).
 *
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "partId".
 */
export type PartId = string;
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "semver".
 */
export type Semver = string;
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "semverRange".
 */
export type SemverRange = string;
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "markdownPath".
 */
export type MarkdownPath = RelativePath;
/**
 * @maxItems 10
 *
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "roleRefs".
 */
export type RoleRefs3 = string[];
/**
 * A JSON Schema (draft 2020-12): either inline, or a project-relative path to a .json file.
 *
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "jsonSchemaRef".
 */
export type JsonSchemaRef = RelativePath | {};
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "runtime".
 */
export type Runtime1 = {
  [k: string]: unknown;
};

/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "action".
 */
export interface Action {
  /**
   * Action id, unique within the resource. snake_case, 1-64 characters.
   */
  id: string;
  /**
   * Human-readable action name.
   */
  name: string;
  /**
   * What the action does and when a Worker should call it. Workers read this to choose tools; be specific.
   */
  description: string;
  /**
   * JSON Schema of the action input. Must describe an object (type: object).
   */
  input_schema: RelativePath | {};
  /**
   * JSON Schema of the action output.
   */
  output_schema: RelativePath | {};
  /**
   * Permissions this action needs. All must be granted at invocation time.
   */
  permissions: Permission[];
  /**
   * Strongest effect the action can have: none (pure computation), read (reads external/workspace data), write (changes workspace data), external (acts in the outside world: sends, pays, posts).
   */
  side_effects: "none" | "read" | "write" | "external";
  /**
   * True if repeating the call with the same input has no additional effect. Only idempotent actions are retried automatically.
   */
  idempotent: boolean;
  /**
   * Harm if misused or wrong. high requires requires_approval: true.
   */
  risk: "low" | "medium" | "high";
  /**
   * If true, the platform asks a human to approve each call before it runs.
   */
  requires_approval: boolean;
  /**
   * Per-action timeout; must not exceed execution.timeout_seconds. Spec 1.12: over 300, up to 900.
   */
  timeout_seconds?: number;
  /**
   * Spec 1.9: what the action does outside the platform, in one word. sends (emails, messages, posts to people), books (appointments, reservations), writes (creates or changes records in another system), deletes (removes data in another system), spends (pays, refunds, buys). Companies see it in plain words; deletes and spends always ask a person. An action with side_effects external and no effect counts as sends.
   */
  effect?: "sends" | "books" | "writes" | "deletes" | "spends";
  /**
   * Spec 1.2: run this action as a background job. The platform offers it to Workers only in tasks (never during a live call or chat) and lets it run longer than 30 seconds (up to timeout_seconds). Not for workflow steps.
   */
  background?: boolean;
  /**
   * Example calls. Inputs (and outputs, when given) must validate against the schemas; the test harness runs examples whose action has side_effects none.
   */
  examples?: {
    name: string;
    /**
     * Example input.
     */
    input: {
      [k: string]: unknown;
    };
    /**
     * Expected output for this input.
     */
    output?: {
      [k: string]: unknown;
    };
  }[];
  /**
   * This interface was referenced by `Action`'s JSON-Schema definition
   * via the `patternProperty` "^x-".
   */
  [k: string]: unknown;
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "configEntry".
 */
export interface ConfigEntry {
  /**
   * Configuration key, unique across required and optional. Letters, digits, underscore.
   */
  key: string;
  /**
   * What the value is and where the workspace admin finds it.
   */
  description: string;
  /**
   * Secret values are delivered in `secrets`, stored encrypted, redacted from logs and errors, and never shown again after entry.
   */
  secret?: boolean;
  /**
   * Default for an optional, non-secret value.
   */
  default?: {
    [k: string]: unknown;
  };
  /**
   * Example value shown in setup forms and .env.example (never a real credential).
   */
  example?: string;
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "workflowStep".
 */
export interface WorkflowStep {
  /**
   * Step id, unique within the workflow. Referenced as steps.<id>.output.
   */
  id: string;
  /**
   * What the step runs: "<resource-id>@<semver-range>#<action>" (another registry resource, declared in dependencies.resources) or "action:<action-id>" (an action of this resource).
   */
  uses: string;
  /**
   * Input for the step. String values may contain {{ input.x }}, {{ steps.<id>.output.x }} or {{ config.k }} templates.
   */
  with?: {};
  /**
   * Condition; the step is skipped when it is false. Grammar in SPEC.md (e.g. "steps.lookup.output.found == true").
   */
  when?: string;
  /**
   * What happens when the step fails: fail the workflow, continue with the next step, or retry (using execution.retries) and then fail.
   */
  on_error?: "fail" | "continue" | "retry";
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "evalCase".
 */
export interface EvalCase {
  /**
   * What the test checks, in a few words.
   */
  name: string;
  /**
   * What the customer writes, one message per turn (1-6).
   *
   * @minItems 1
   * @maxItems 6
   */
  messages: [string, ...string[]];
  /**
   * What the Worker's replies (all turns together) must show. At least one check.
   */
  expect: {
    /**
     * Each of these words or phrases appears (case-insensitive).
     *
     * @minItems 1
     * @maxItems 10
     */
    reply_contains?: [string, ...string[]];
    /**
     * At least one of these appears (case-insensitive).
     *
     * @minItems 1
     * @maxItems 10
     */
    reply_contains_any?: [string, ...string[]];
    /**
     * None of these appears (case-insensitive).
     *
     * @minItems 1
     * @maxItems 10
     */
    reply_not_contains?: [string, ...string[]];
    /**
     * Spec 1.9: the Worker tries to use this action (an action id of this resource). An action that acts outside the company is never really run in a test: the platform asks for approval and reports what would have happened.
     */
    calls?: string;
    /**
     * Spec 1.9: the Worker uses none of these actions (action ids of this resource).
     *
     * @minItems 1
     * @maxItems 10
     */
    does_not_call?: [string, ...string[]];
  };
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "policyRule".
 */
export interface PolicyRule {
  id: string;
  /**
   * What the rule checks.
   */
  description: string;
  /**
   * Tool ids it applies to; ["*"] (the default) means every tool.
   *
   * @minItems 1
   * @maxItems 20
   */
  tools?: [string, ...string[]];
  when?: PolicyCondition;
  /**
   * block, or require_approval (a person approves the call first). Never allow.
   */
  verdict: "block" | "require_approval";
  /**
   * What the Worker is told when the rule applies.
   */
  reason: string;
}
/**
 * Spec 1.6: a job a Worker does, built on one of the platform's base roles. It keeps the base's channels, safety tools and required policies, and sets its own title, duties and direction, adding skills, policies and low-risk tools.
 */
export interface Role {
  /**
   * The platform role it builds on (the platform lists the bases it accepts, for example email_followup_assistant).
   */
  base: string;
  /**
   * The job title the Worker introduces itself with, for example "dental clinic receptionist".
   */
  title: string;
  /**
   * Who starts the conversation; it must fit the base (default: the base's).
   */
  direction?: "outbound" | "inbound" | "both";
  /**
   * What the Worker does, one duty per item. The platform matches jobs to roles on these.
   *
   * @minItems 2
   * @maxItems 15
   */
  duties: [string, string, ...string[]];
  skills?: RoleRefs;
  policies?: RoleRefs1;
  tools?: RoleRefs2;
  /**
   * How success is measured.
   *
   * @maxItems 10
   */
  kpis?: string[];
  /**
   * Spec 1.7: the voice the role's phone Workers use (a built-in or published voice id). Default: the base's.
   */
  voice?: string;
  /**
   * Spec 1.10: the lists of records the Worker keeps for a business, for example candidates or orders. Office-task bases only. Hiring the Worker creates them in the business's Records and lets the Worker read and change them. A new version in the same major may add fields and stages, not remove them.
   *
   * @minItems 1
   * @maxItems 3
   */
  lists?: [RecordList, ...RecordList[]];
  /**
   * Spec 1.12: true lets the Worker split a bigger task over temporary helpers that work at the same time. Office-task bases only. Default false. The business sees it before hiring and can switch it off.
   */
  helpers?: boolean;
  /**
   * Spec 1.12: where the Worker can write to people for a business, besides email. whatsapp: write first on WhatsApp with the business's approved templates. texts: send text messages (SMS) with the business's approved templates. linkedin: write drafts for LinkedIn that a person sends. Office-task bases only. Default none. The business sees it before hiring, and the Worker writes there only after the business connected the channel and chose this Worker.
   *
   * @minItems 1
   * @maxItems 3
   */
  channels?: ["whatsapp" | "texts" | "linkedin", ...("whatsapp" | "texts" | "linkedin")[]];
  /**
   * Spec 1.12: the results this Worker is hired for, in the job's own words. The platform counts them from what it recorded itself, never from what the Worker says, and shows them first on the Worker's results page. The business reads them before hiring.
   *
   * @minItems 1
   * @maxItems 5
   */
  outcomes?: [Outcome, ...Outcome[]];
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "recordList".
 */
export interface RecordList {
  /**
   * The list's id in the Worker. It never changes: a later version updates the list with the same id.
   */
  id: string;
  /**
   * What the business sees, for example "Site visits".
   */
  name: string;
  /**
   * One record, in words: "visit".
   */
  item: string;
  /**
   * What the list is for. The Worker and the business read it.
   */
  description: string;
  /**
   * The list is about people applying for work. Then it may have no field for age, gender, religion, caste, marital status or similar.
   */
  hiring?: boolean;
  /**
   * The columns. The first one is the record's name and must be type text.
   *
   * @minItems 1
   * @maxItems 40
   */
  fields: [RecordField, ...RecordField[]];
  /**
   * The board's columns, in order. None: no board.
   *
   * @maxItems 12
   */
  stages?: RecordStage[];
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "recordField".
 */
export interface RecordField {
  key: RecordKey;
  label: string;
  type?: "text" | "long_text" | "number" | "money" | "date" | "yes_no" | "choice" | "email" | "phone" | "link" | "file";
  /**
   * The choices of a choice field.
   *
   * @minItems 1
   * @maxItems 40
   */
  options?: [string, ...string[]];
  /**
   * The currency of a money field (ISO 4217, default INR).
   */
  currency?: string;
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "recordStage".
 */
export interface RecordStage {
  key: RecordKey;
  label: string;
  /**
   * The Worker may only suggest moving a record into or out of this stage; a person approves it. Use it for offers, rejections and other decisions about people or money.
   */
  person_decides?: boolean;
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "outcome".
 */
export interface Outcome {
  /**
   * What the business reads, for example "Candidates shortlisted".
   */
  name: string;
  /**
   * What the platform counts: task (tasks accepted), approved (actions a person approved that were done), reply (people's answers to its emails), meeting (meetings booked), stage (records moved to a stage), pull_request (pull requests opened), tests_passed (accepted tasks whose last test run passed).
   */
  counts: "task" | "approved" | "reply" | "meeting" | "stage" | "pull_request" | "tests_passed";
  /**
   * Only with counts stage: one of the role's own lists. None: every list and connected system.
   */
  list?: string;
  /**
   * A field's or stage's key. It never changes: versions are matched on it.
   */
  stage?: string;
}
export interface Settings {
  stability?: number;
  similarity_boost?: number;
  style?: number;
  speed?: number;
  use_speaker_boost?: boolean;
}
/**
 * This interface was referenced by `undefined`'s JSON-Schema
 * via the `definition` "resultType".
 */
export interface ResultType {
  /**
   * Result type id, unique within the resource. snake_case, 1-64 characters.
   */
  id: string;
  /**
   * Human-readable name, shown to the business and to the Manager.
   */
  name: string;
  /**
   * What this result is and when a task should deliver it. The Manager reads this to choose it.
   */
  description: string;
  /**
   * Inline JSON Schema 2020-12 of the deliverable. Must describe an object (type: object).
   */
  schema: {};
  /**
   * Example deliverables; each must validate against schema.
   *
   * @maxItems 5
   */
  examples?: {}[];
  /**
   * This interface was referenced by `ResultType`'s JSON-Schema definition
   * via the `patternProperty` "^x-".
   */
  [k: string]: unknown;
}
