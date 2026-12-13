import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isModelSelection,
  type ConnectionId,
  type ConnectionView,
} from "../../../packages/contracts/src/providers.ts";
import { configureProviders, customEndpoint, officialBaseUrls } from "../../../packages/providers/src/compatible.ts";

import { embeddingProviders, isEmbeddingProvider, validEmbeddingModel, type EmbeddingProvider, type EmbeddingTarget } from "../../../packages/contracts/src/embeddings.ts";
import type { CallCapture } from "../../../packages/providers/src/capture.ts";
import { fetchEmbeddings } from "../../../packages/providers/src/embeddings.ts";

import { isSpeechSelection, speechModels, speechVoices, type SpeechSelection, type SpeechSettings } from "../../../packages/contracts/src/speech.ts";
import { generateVideo } from "../../../packages/providers/src/video.ts";
import { generateImage } from "../../../packages/providers/src/images.ts";
import type { ImageModel, ImageQuality, ImageSize, VideoOptions, VideoRatio } from "../../../packages/contracts/src/media.ts";
import { synthesizeSpeech } from "../../../packages/providers/src/speech.ts";

const ids = ["custom", "openrouter", "openai", "gemini", "anthropic", "voyage"] as const;
const windows = process.platform === "win32";

interface RecordData {
  revision: number;
  baseUrl: string;
  defaultModel: string;
  embeddingModel?: string;
  speech?: SpeechSelection;
  // Only Windows stores a supplied key on disk, encrypted for the current OS user.
  source: "environment" | "none" | "supplied";
  encrypted?: string;
}

const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const dpapiOptions = { encoding: "utf8", timeout: 30_000, windowsHide: true } as const;

function dpapiArgs(operation: "Protect" | "Unprotect") {
  // Each input line is one base64 value. Preserve its position even if one old key is unreadable.
  const script = `
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.Security
    $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
    while ($null -ne ($line=[Console]::In.ReadLine())) {
      try {
        $bytes=[Convert]::FromBase64String($line)
        $result=[Security.Cryptography.ProtectedData]::${operation}($bytes,$null,$scope)
        [Console]::WriteLine([Convert]::ToBase64String($result))
      } catch { [Console]::WriteLine('-') }
    }`;
  return ["-NoProfile", "-NonInteractive", "-Command", script];
}

function unprotectKeys(values: string[]): string[] {
  const result = spawnSync(powershell, dpapiArgs("Unprotect"), { ...dpapiOptions, input: values.join("\n") });
  if (result.status !== 0 || !result.stdout) throw new Error("key_storage_failed");
  const lines = result.stdout.trimEnd().split(/\r?\n/);
  if (lines.length !== values.length) throw new Error("key_storage_failed");
  return lines;
}

export class ConnectionError extends Error {
  readonly status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

export function protectKey(key: string) {
  return transformKey("Protect", Buffer.from(key, "utf8").toString("base64"));
}

export async function unprotectKey(encrypted: string) {
  return Buffer.from(await transformKey("Unprotect", encrypted), "base64").toString("utf8");
}

function transformKey(operation: "Protect" | "Unprotect", value: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new ConnectionError(503, "key_storage_failed"));
    const child = execFile(powershell, dpapiArgs(operation), dpapiOptions, (error, stdout) => {
      if (error) return fail();
      const result = stdout.trimEnd();
      if (!/^[A-Za-z0-9+/]+=*$/.test(result)) fail();
      else resolve(result);
    });
    child.stdin?.once("error", fail);
    child.stdin?.end(value);
  });
}

export class Connections {
  private readonly directory: string;
  private readonly env: NodeJS.ProcessEnv;
  private readonly records = new Map<ConnectionId, RecordData>();
  private readonly keys = new Map<ConnectionId, string>();
  adapters: ReturnType<typeof configureProviders>;

  constructor(directory: string, env: NodeJS.ProcessEnv) {
    this.directory = directory;
    this.env = { ...env };
    for (const id of ids) {
      const path = this.path(id);
      if (!existsSync(path)) continue;
      const record: RecordData = JSON.parse(readFileSync(path, "utf8"));
      this.records.set(id, record);
    }
    const encrypted = [...this.records].flatMap(([id, record]) =>
      record.source === "supplied" && record.encrypted && /^[A-Za-z0-9+/]+=*$/.test(record.encrypted)
        ? [{ id, value: record.encrypted }]
        : [],
    );
    if (windows && encrypted.length) {
      try {
        const keys = unprotectKeys(encrypted.map(item => item.value));
        encrypted.forEach(({ id }, index) => {
          const value = keys[index];
          if (value && value !== "-") this.keys.set(id, Buffer.from(value, "base64").toString("utf8"));
        });
      } catch {
        // Keep the settings available for key replacement if DPAPI cannot start.
      }
    }
    this.adapters = this.configure();
  }

  private path(id: ConnectionId) {
    return join(this.directory, `connection-${id}.json`);
  }
  private defaults(id: ConnectionId): RecordData {
    return {
      revision: 0,
      baseUrl: id === "custom" ? (customEndpoint(this.env.AGS_CUSTOM_BASE_URL) ?? "") : officialBaseUrls[id],
      defaultModel: id === "voyage" ? "" : this.env[`AGS_${id.toUpperCase()}_MODEL`]?.trim() ?? "",
      source: "environment",
    };
  }
  private key(id: ConnectionId, record: RecordData) {
    if (record.source === "supplied") return this.keys.get(id);
    if (record.source === "environment" && record.baseUrl === this.defaults(id).baseUrl)
      return this.env[`AGS_${id.toUpperCase()}_API_KEY`];
  }
  private configure() {
    const env: NodeJS.ProcessEnv = {};
    for (const id of ids) {
      const record = this.records.get(id) ?? this.defaults(id);
      const prefix = `AGS_${id.toUpperCase()}`;
      const key = this.key(id, record);
      env[`${prefix}_MODEL`] = record.defaultModel;
      env[`${prefix}_API_KEY`] = key;
      if (id === "custom" && (record.source !== "supplied" || key)) env.AGS_CUSTOM_BASE_URL = record.baseUrl;
    }
    return configureProviders(env);
  }
  view(id: ConnectionId): ConnectionView {
    const record = this.records.get(id) ?? this.defaults(id);
    return {
      revision: record.revision,
      defaultModel: record.defaultModel,
      baseUrl: record.baseUrl,
      hasKey: Boolean(this.key(id, record)),
      needsKey: record.source === "supplied" && !this.key(id, record),
      persistentKeys: windows,
    };
  }
  embeddingTargets(): EmbeddingTarget[] {
    return embeddingProviders.map(provider => {
      const record = this.records.get(provider) ?? this.defaults(provider);
      const key = this.key(provider, record);
      return { provider, model: record.embeddingModel ?? "", revision: record.revision, baseUrl: record.baseUrl, hasKey:Boolean(key),
        enabled: Boolean(key || (provider === "custom" && record.baseUrl && record.source !== "supplied")) };
    });
  }

  async saveEmbedding(body: unknown) {
    if (!body || typeof body !== "object" || !("provider" in body) || !isEmbeddingProvider(body.provider)
      || !("revision" in body) || !("model" in body) || typeof body.model !== "string"
      || !validEmbeddingModel(body.provider, body.model)) throw new ConnectionError(400, "invalid_embedding_model");
    const view = this.view(body.provider);
    await this.save(body.provider, { revision: body.revision, baseUrl: view.baseUrl, defaultModel: view.defaultModel }, body.model);
    return this.embeddingTargets();
  }

  embed(provider: EmbeddingProvider, model: string, revision: number, inputs: string[], signal: AbortSignal,
    begin: () => CallCapture | undefined, inputType?: "query" | "document") {
    const record = this.records.get(provider) ?? this.defaults(provider);
    if (!model || record.embeddingModel !== model || record.revision !== revision)
      throw new ConnectionError(409, "embedding_model_changed");
    const key = this.key(provider, record);
    if (!record.baseUrl || (!key && (provider !== "custom" || record.source === "supplied")))
      throw new ConnectionError(409, "provider_unavailable");
    return fetchEmbeddings(provider, record.baseUrl, key, model, inputs, signal, begin(), inputType);
  }

  videoGenerator(revision: number, aspectRatio:VideoRatio, options:VideoOptions) {
    const record = this.records.get("gemini") ?? this.defaults("gemini");
    if (revision !== record.revision) throw new ConnectionError(409, "settings_changed");
    const key = this.key("gemini", record);
    if (!key) throw new ConnectionError(409, "video_key_required");
    return (prompt: string, signal: AbortSignal, png?:string) => generateVideo(key, aspectRatio, options, prompt, signal, png);
  }

  imageGenerator(revision: number, size:ImageSize, quality:ImageQuality) {
    const record = this.records.get("openai") ?? this.defaults("openai");
    if (revision !== record.revision) throw new ConnectionError(409, "settings_changed");
    const key = this.key("openai", record);
    if (!key) throw new ConnectionError(409, "image_key_required");
    return (model: ImageModel, prompt: string, signal: AbortSignal, png?:string) => generateImage(key, model, size, quality, prompt, signal, png);
  }

  speechSettings(): SpeechSettings {
    const record = this.records.get("openai") ?? this.defaults("openai");
    const { model, voice } = record.speech ?? { model: speechModels[0], voice: speechVoices[0] };
    return { model, voice, revision: record.revision, hasKey: !!this.key("openai", record) };
  }

  async saveSpeech(body: unknown) {
    if (!isSpeechSelection(body) || !("revision" in body)) throw new ConnectionError(400, "invalid_speech_settings");
    const view = this.view("openai");
    await this.save("openai", { ...view, revision: body.revision }, undefined, { model: body.model, voice: body.voice });
    return this.speechSettings();
  }

  async speak(revision: number, text: string, signal: AbortSignal) {
    const record = this.records.get("openai") ?? this.defaults("openai");
    if (revision !== record.revision) throw new ConnectionError(409, "settings_changed");
    const key = this.key("openai", record);
    if (!key) throw new ConnectionError(409, "speech_key_required");
    try {
      return await synthesizeSpeech(key, this.speechSettings(), text, signal);
    } catch { throw new ConnectionError(502, "speech_failed"); }
  }

  async save(id: ConnectionId, body: unknown, embeddingModel?: string, speech?: SpeechSelection) {
    const old = this.records.get(id) ?? this.defaults(id);
    if (
      !body ||
      typeof body !== "object" ||
      !("revision" in body) ||
      typeof body.revision !== "number" ||
      !("defaultModel" in body) ||
      typeof body.defaultModel !== "string" ||
      (body.defaultModel !== "" && !isModelSelection({ provider: id, model: body.defaultModel })) ||
      !("baseUrl" in body) ||
      typeof body.baseUrl !== "string" ||
      body.baseUrl.length > 2048
    )
      throw new ConnectionError(400, "invalid_connection");
    if (body.revision !== old.revision) throw new ConnectionError(409, "settings_changed");
    const input = "key" in body ? body.key : undefined;
    if (
      input !== undefined &&
      input !== null &&
      (typeof input !== "string" || !/^[!-~]{1,4096}$/.test(input))
    )
      throw new ConnectionError(400, "invalid_connection");
    let baseUrl = id === "custom" ? "" : officialBaseUrls[id];
    if (id === "custom") {
      try {
        baseUrl = customEndpoint(body.baseUrl) ?? "";
      } catch {
        throw new ConnectionError(400, "invalid_connection_url");
      }
    }
    if (baseUrl !== old.baseUrl && this.key(id, old) && input === undefined)
      throw new ConnectionError(400, "new_endpoint_key");
    if (!baseUrl && typeof input === "string") throw new ConnectionError(400, "invalid_connection_url");
    const record: RecordData = {
      ...old,
      ...(embeddingModel !== undefined && { embeddingModel }),
      ...(speech && { speech }),
      revision: old.revision + 1,
      baseUrl,
      defaultModel: body.defaultModel,
    };
    if (input !== undefined || baseUrl !== old.baseUrl) {
      record.source = typeof input === "string" ? "supplied" : "none";
      delete record.encrypted;
      if (windows && typeof input === "string") {
        record.encrypted = await protectKey(input);
        // Another request may have saved this connection while PowerShell was running.
        if ((this.records.get(id)?.revision ?? 0) !== old.revision)
          throw new ConnectionError(409, "settings_changed");
      }
    }
    const dest = this.path(id);
    const temp = `${dest}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: "wx", flush: true });
      renameSync(temp, dest);
    } finally {
      rmSync(temp, { force: true });
    }
    if (typeof input === "string") this.keys.set(id, input);
    else if (record.source !== "supplied") this.keys.delete(id);
    this.records.set(id, record);
    this.adapters = this.configure();
    return this.view(id);
  }
}
