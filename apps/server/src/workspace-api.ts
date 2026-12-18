import { basename } from "node:path";
import { createExampleProject } from "./example-project.ts";
import { stateText } from "./section-state.ts";
import { isModelSelection } from "../../../packages/contracts/src/providers.ts";
import { isPreset, validSessionTitle } from "../../../packages/contracts/src/sessions.ts";
import { workspaceWrite } from "./workspace-writes.ts";
import { canBookmark, maxReferenceChars, recentLocations, type FileCandidates, type MaterialOverview } from "../../../packages/contracts/src/workspace.ts";
import { newWebLinkInput } from "../../../packages/contracts/src/web-links.ts";
import { compareGitHubDocument, githubHead } from "./github-document.ts";
import { githubDocument } from "../../../packages/contracts/src/github-document.ts";
import { changedLink, validGitHubKey } from "./github-access.ts";
import { cliAccount, validAccount } from "./github-cli.ts";
import type { IncomingMessage } from "node:http";
import type { SessionStore } from "./sessions.ts";
import {
  WorkspaceError,
  droppedFile,
  findFileNames,
  listEntries,
  locate,
  readLines,
  sourceRootKey,
  registerFolder,
  searchWorkspace,
} from "./workspace-files.ts";

type Json = (value: unknown, status?: number) => void;
export async function workspaceApi(
  path: string,
  req: IncomingMessage,
  store: SessionStore,
  privateDir: string,
  readBody: (req: IncomingMessage, limit?: number) => Promise<unknown>,
  json: Json,
  allow: (methods: string) => void,
) {
  if (path === "/api/projects/recent-folders")
    return req.method === "GET" ? json(store.recentRoots()) : allow("GET");
  if (path === "/api/projects/folder-preview" || path === "/api/projects/connect-folder") {
    if (req.method !== "POST") return allow("POST");
    const body = await readBody(req);
    if (!body || typeof body !== "object" || !("path" in body) || typeof body.path !== "string" || body.path.length > 4096)
      throw new WorkspaceError(400, "invalid_folder");
    const root = await registerFolder(body.path, privateDir).catch(error => {
      if (error instanceof WorkspaceError) throw error;
      throw new WorkspaceError(404, "path_unavailable");
    });
    const key = sourceRootKey(root);
    if (path === "/api/projects/folder-preview")
      return json({ path: root.path, key, name: basename(root.path), matches: store.folderMatches(root) });
    if (!("approved" in body) || body.approved !== true || !("sessionId" in body) || typeof body.sessionId !== "string" ||
        !("sectionRevision" in body) || typeof body.sectionRevision !== "number" || !Number.isSafeInteger(body.sectionRevision) ||
        body.sectionRevision < 0 || !("writable" in body) || typeof body.writable !== "boolean" ||
        ("name" in body) === ("sectionId" in body)) throw new WorkspaceError(400, "invalid_workspace_request");
    if (!("key" in body) || body.key !== key) throw new WorkspaceError(409, "folder_changed");
    const target = "name" in body && typeof body.name === "string" && body.name.trim() && body.name.length <= 100
      ? { name: body.name.trim(), writable: body.writable }
      : "sectionId" in body && typeof body.sectionId === "string" && body.sectionId
        ? { sectionId: body.sectionId, writable: body.writable } : null;
    if (!target) throw new WorkspaceError(400, "invalid_workspace_request");
    return json(store.startFolder(body.sessionId, body.sectionRevision, root, target));
  }
  if (path === "/api/projects/example") {
    if (req.method !== "POST") return allow("POST");
    const body = await readBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length)
      throw new WorkspaceError(400, "invalid_workspace_request");
    return json({ id: await createExampleProject(store, privateDir) }, 201);
  }
  const sectionName = /^\/api\/projects\/([a-f0-9-]{36})\/sections\/([a-f0-9-]{36})\/name$/.exec(path);
  if (sectionName?.[1] && sectionName[2]) {
    if (req.method !== "PUT") return allow("PUT");
    const body = await readBody(req);
    if (!body || typeof body !== "object" || !("name" in body) || typeof body.name !== "string" ||
        !body.name.trim() || body.name.length > 100 || !("previous" in body) || typeof body.previous !== "string")
      throw new WorkspaceError(400, "invalid_name");
    const result = store.renameSection(sectionName[1], sectionName[2], body.previous, body.name.trim());
    if (!result.changed) return json({ error: "section_name_changed", name: result.name }, 409);
    return json({ name: result.name });
  }
  const links = /^\/api\/projects\/([a-f0-9-]{36})\/sections\/([a-f0-9-]{36})\/web-links(?:\/([a-f0-9-]{36})(\/compare|\/github|\/codex)?)?$/.exec(path);
  if (links?.[2]) {
    const section = links[2], link = links[3];
    if (store.sectionProject(section) !== links[1]) throw new WorkspaceError(404, "unknown_section");
    if (link && links[4]) {
      if (links[4] === "/codex") {
        if (!store.webLinks(section).some(item=>item.id===link)) throw new WorkspaceError(404,"unknown_section");
        if (req.method==="GET") return json(store.prReviews.records(link));
        if (req.method!=="POST") return allow("GET, POST");
        const body=await readBody(req,2048);
        if (body && typeof body==="object" && !Array.isArray(body)) {
          if ("preview" in body && body.preview===true && "session" in body && typeof body.session==="string" &&
              "revision" in body && typeof body.revision==="number" &&
              "sectionRevision" in body && typeof body.sectionRevision==="number" && Object.keys(body).length===4)
            return json(await store.prReviews.preview(link,body.revision,body.session,body.sectionRevision));
          if ("approved" in body && body.approved===true && "ticket" in body &&
              typeof body.ticket==="string" && Object.keys(body).length===2)
            return json({id:store.prReviews.start(link,body.ticket)},202);
          if ("decline" in body && typeof body.decline==="string" && /^[a-f0-9-]{36}$/.test(body.decline) &&
              "run" in body && typeof body.run==="string" && /^[a-f0-9-]{36}$/.test(body.run) && Object.keys(body).length===2) {
            store.prReviews.decline(link,body.run,body.decline);
            return json({id:body.run},202);
          }
          if ("refresh" in body && body.refresh===true && "run" in body &&
              typeof body.run==="string" && /^[a-f0-9-]{36}$/.test(body.run) && Object.keys(body).length===2)
            return json(await store.prReviews.refresh(link,body.run));
          if ("interrupt" in body && body.interrupt===true && "run" in body &&
              typeof body.run==="string" && /^[a-f0-9-]{36}$/.test(body.run) && Object.keys(body).length===2) {
            store.prReviews.interrupt(link,body.run);
            return json({id:body.run},202);
          }
        }
        throw new WorkspaceError(400,"invalid_pr_review");
      }
      const manage = links[4] === "/github";
      if (manage && req.method === "GET") {
        const source = store.webLinks(section).find(item => item.id === link);
        if (!source || !githubDocument(source.url)) throw new WorkspaceError(400,"invalid_github_document");
        return json(await cliAccount(AbortSignal.timeout(10_000)));
      }
      if (manage ? req.method !== "PUT" && req.method !== "DELETE" : req.method !== "POST")
        return allow(manage ? "GET, PUT, DELETE" : "POST");
      const body = await readBody(req);
      if (!body || typeof body !== "object" || !("approved" in body) || body.approved !== true ||
          !("revision" in body) || !Number.isSafeInteger(body.revision)) throw new WorkspaceError(400, "invalid_github_document");
      const selected = () => {
        const current = store.webLinks(section).find(item => item.id === link && item.revision === body.revision);
        if (!current) throw changedLink();
        return current;
      };
      const source = selected();
      if (manage) {
        const document = githubDocument(source.url);
        if (!document) throw new WorkspaceError(400,"invalid_github_document");
        if (req.method === "PUT" && "cli" in body) {
          if ("key" in body || !validAccount(body.cli)) throw new WorkspaceError(400,"invalid_github_account");
          const signal = AbortSignal.timeout(15_000);
          const account = await cliAccount(signal,body.cli);
          selected();
          await githubHead(document.repository,signal,account);
          await cliAccount(signal,account);
          await store.github.save(section,source,account);
        } else if (req.method === "PUT") {
          if (!("key" in body) || !validGitHubKey(body.key)) throw new WorkspaceError(400,"invalid_github_key");
          await githubHead(document.repository,AbortSignal.timeout(15_000),body.key);
          await store.github.save(section,source,body.key);
        } else {
          if (!source.github) throw new WorkspaceError(409,"github_disconnected");
          await store.github.save(section,source);
        }
        return json(store.webLinks(section).find(item => item.id === link));
      }
      const key = await store.github.credential(source);
      try {
        const comparison = await compareGitHubDocument(source.url,key,selected);
        selected();
        return json(comparison);
      } catch (error) {
        selected();
        if (key && error instanceof WorkspaceError && ["github_auth_invalid","github_cli_login"].includes(error.message))
          await store.github.save(section,source,undefined,true);
        throw error;
      }
    }
    if (!link && req.method === "GET") return json(store.webLinks(section));
    if (link ? req.method !== "PUT" && req.method !== "DELETE" : req.method !== "POST")
      return allow(link ? "PUT, DELETE" : "GET, POST");
    const body = await readBody(req);
    const input = newWebLinkInput(body);
    if (!input && req.method !== "DELETE") throw new WorkspaceError(400, "invalid_web_link");
    if (!link && input) return json(store.addWebLink(section, input), 201);
    if (!link || !body || typeof body !== "object" || !("revision" in body) ||
        typeof body.revision !== "number" || !Number.isSafeInteger(body.revision) || body.revision < 1)
      throw new WorkspaceError(400, "invalid_web_link");
    return json(store.changeWebLink(section, link, body.revision, req.method === "DELETE" ? undefined : input));
  }
  const presets = /^\/api\/projects\/([a-f0-9-]{36})\/chat-presets(?:\/([a-f0-9-]{36}))?$/.exec(path);
  if (presets?.[1]) {
    const project = presets[1];
    if (!store.project(project)) throw new WorkspaceError(404, "unknown_project");
    if (presets[2]) {
      if (req.method !== "DELETE") return allow("DELETE");
      store.removeProjectChatPreset(project, presets[2]);
      return json({ removed: true });
    }
    if (req.method === "GET") return json(store.projectChatPresets(project));
    if (req.method !== "POST") return allow("GET, POST");
    const body = await readBody(req);
    if (!isModelSelection(body) || !("name" in body) || !validSessionTitle(body.name) ||
      !("preset" in body) || !isPreset(body.preset)) throw new WorkspaceError(400, "invalid_project_preset");
    return json(store.addProjectChatPreset(project, body.name.trim(), body, body.preset), 201);
  }
  const route =
    /^\/api\/projects(?:\/([a-f0-9-]{36})\/(sections|root|entries|file|file-names|shortcuts|materials|search|activity|attach|state-source|edit|propose|approve))?$/.exec(
      path,
    );
  if (!route) throw new WorkspaceError(404, "unknown_route");
  const [, id, action] = route;
  if (!id && req.method === "GET") return json(store.catalog());
  const project = id ? store.project(id) : undefined;
  if (id && !project) throw new WorkspaceError(404, "unknown_project");
  if (action === "activity" && id) return req.method === "GET" ? json(store.fileActivity(id)) : allow("GET");
  if (action === "shortcuts" && id && project && req.method === "GET") {
    if (!project.root || !project.identity) throw new WorkspaceError(409, "no_workspace_folder");
    return json({rootKey:sourceRootKey({path:project.root,identity:project.identity}), ...store.shortcuts(id)});
  }
  if (action === "materials" && req.method !== "GET" && req.method !== "POST") return allow("GET, POST");
  const method = action === "materials" && req.method === "GET" ? "GET" : action === "root" || action === "shortcuts" ? "PUT" : "POST";
  if (action === "shortcuts" && req.method !== method) return allow("GET, PUT");
  if (req.method !== method) return allow(id ? method : "GET, POST");
  const body = method === "GET" ? {} : await readBody(req, action === "propose" ? 6 * 1024 * 1024 + 8192 : undefined);
  if (!body || typeof body !== "object") throw new WorkspaceError(400, "invalid_workspace_request");
  if (!id || action === "sections") {
    if (!("name" in body) || typeof body.name !== "string" || !body.name.trim() || body.name.length > 100)
      throw new WorkspaceError(400, "invalid_name");
    const name = body.name.trim();
    return json({ id: id ? store.addSection(id, name) : store.addProject(name) }, 201);
  }
  if (!project) throw new WorkspaceError(404, "unknown_project");
  try {
    if (action === "root") {
      if (
        ("writable" in body && typeof body.writable !== "boolean") ||
        !("previous" in body) ||
        (body.previous !== null && typeof body.previous !== "string") ||
        !("path" in body) ||
        (body.path !== null && (typeof body.path !== "string" || !body.path || body.path.length > 4096))
      )
        throw new WorkspaceError(400, "invalid_folder");
      const root = body.path === null ? null : await registerFolder(body.path, privateDir);
      if (!store.linkRoot(id, body.previous, root, "writable" in body && body.writable === true))
        throw new WorkspaceError(409, "folder_changed");
      return json({ root: root?.path ?? null });
    }
    if (!project.root || !project.identity) throw new WorkspaceError(409, "no_workspace_folder");
    if ("root" in body && body.root !== project.root) throw new WorkspaceError(409, "folder_changed");
    const root = { path: project.root, identity: project.identity };
    const checkActive = () => {
      if (req.socket.destroyed) throw new WorkspaceError(409, "search_cancelled");
      const current = store.project(id);
      if (current?.root !== root.path || current.identity !== root.identity)
        throw new WorkspaceError(409, "folder_changed");
    };
    if ("rootKey" in body && body.rootKey !== sourceRootKey(root))
      throw new WorkspaceError(409, "folder_changed");
    if (action === "materials") {
      // Resuming a list must not record a visit or move a recent folder to the front.
      let path = "";
      let offset = 0;
      if (method === "POST") {
        if (!("rootKey" in body)) throw new WorkspaceError(409, "folder_changed");
        if (!("path" in body) || typeof body.path !== "string" || body.path.length > 4096)
          throw new WorkspaceError(400, "invalid_path");
        if (!("offset" in body) || typeof body.offset !== "number" || !Number.isSafeInteger(body.offset) || body.offset < 0)
          throw new WorkspaceError(400, "invalid_range");
        path = body.path;
        offset = body.offset;
      }
      const directory = await listEntries(root, path, offset);
      checkActive();
      return json({
        rootKey: sourceRootKey(root), ...store.shortcuts(id), recent: recentLocations(store.fileActivity(id)), directory,
      } satisfies MaterialOverview);
    }
    if (action === "file-names") {
      if (!("root" in body) || ("query" in body) === ("droppedPath" in body))
        throw new WorkspaceError(400, "invalid_workspace_request");
      let result: Omit<FileCandidates, "rootKey">;
      if ("droppedPath" in body && typeof body.droppedPath === "string" && body.droppedPath.length <= 4096) {
        result = { paths: [await droppedFile(root, body.droppedPath)], limited: false };
      } else if ("query" in body && typeof body.query === "string" && body.query.length <= 255 &&
          !/[\r\n\0]/.test(body.query) && (!("exact" in body) || typeof body.exact === "boolean")) {
        result = await findFileNames(root, body.query, "exact" in body && body.exact === true, checkActive);
      } else throw new WorkspaceError(400, "invalid_search");
      checkActive();
      return json({ ...result, rootKey: sourceRootKey(root) });
    }
    if (!("path" in body) || typeof body.path !== "string" || body.path.length > 4096)
      throw new WorkspaceError(400, "invalid_path");
    if (action === "shortcuts") {
      if (!("rootKey" in body)) throw new WorkspaceError(409,"folder_changed");
      if (!("kind" in body) || (body.kind !== "file" && body.kind !== "folder") ||
          !("pinned" in body) || typeof body.pinned !== "boolean" || !canBookmark({kind:body.kind,path:body.path}))
        throw new WorkspaceError(400,"invalid_shortcut");
      // Removing a missing target must still work.
      if (body.pinned) {
        const {stat} = await locate(root,body.path);
        if (body.kind === "folder" ? !stat.isDirectory() : !stat.isFile())
          throw new WorkspaceError(409,"path_unavailable");
        if (stat.isFile() && stat.nlink !== 1n) throw new WorkspaceError(403,"hardlink_not_supported");
        checkActive();
      }
      store.pinLocation(id,body.kind,body.path,body.pinned);
      return json({rootKey:body.rootKey, ...store.shortcuts(id)});
    }
    if (action === "edit" || action === "propose" || action === "approve")
      return json(
        await workspaceWrite(
          store,
          id,
          root,
          project.writeGrant,
          action,
          body as Record<string, unknown>,
          privateDir,
          () => {
            if (req.socket.destroyed) throw new WorkspaceError(409,"invalid_proposal");
          },
        ),
      );
    if (action === "state-source") {
      if (
        !("section" in body) ||
        typeof body.section !== "string" ||
        !("root" in body) ||
        !("previous" in body) ||
        !(body.previous === null || typeof body.previous === "string") ||
        !("version" in body) ||
        !(body.version === null || (typeof body.version === "string" && /^[a-f0-9]{64}$/.test(body.version)))
      )
        throw new WorkspaceError(400, "invalid_state_file");
      if (body.version !== null) await stateText(root, body.path, body.version);
      checkActive();
      if (!store.setStateSource(id, body.section, body.previous, body.path, body.version))
        throw new WorkspaceError(409, "state_source_changed");
      return json({ saved: true });
    }
    if (action === "attach") {
      const kind = "kind" in body ? body.kind : "file";
      if (kind !== "file" && kind !== "knowledge") throw new WorkspaceError(400, "invalid_reference_kind");
      if (!("session" in body) || typeof body.session !== "string" || !store.get(body.session))
        throw new WorkspaceError(404, "unknown_session");
      if (
        !("root" in body) ||
        !("version" in body) ||
        typeof body.version !== "string" ||
        !/^[a-f0-9]{64}$/.test(body.version)
      )
        throw new WorkspaceError(400, "invalid_version");
      if (
        !("start" in body) ||
        !("end" in body) ||
        typeof body.start !== "number" ||
        typeof body.end !== "number" ||
        !Number.isSafeInteger(body.start) ||
        !Number.isSafeInteger(body.end) ||
        body.start < 1 ||
        body.end < body.start ||
        body.end - body.start >= 80
      )
        throw new WorkspaceError(400, "invalid_range");
      const page = await readLines(root, body.path, body.start, body.version, body.end - body.start + 1);
      if (page.end !== body.end || !page.text.trim()) throw new WorkspaceError(400, "invalid_range");
      if (page.clipped || page.text.length > maxReferenceChars)
        throw new WorkspaceError(413, "reference_too_large");
      checkActive();
      const reference = store.addReference(
        body.session,
        id,
        body.path,
        body.version,
        page.start,
        page.end,
        page.text,
        kind,
      );
      if (!reference) throw new WorkspaceError(409, "reference_limit");
      return json({ id: reference });
    }
    if (action === "search") {
      if (
        ("caseSensitive" in body && typeof body.caseSensitive !== "boolean") ||
        !("query" in body) ||
        typeof body.query !== "string" ||
        !body.query.trim() ||
        body.query.length > 120 ||
        /[\r\n]/.test(body.query)
      )
        throw new WorkspaceError(400, "invalid_search");
      const result = await searchWorkspace(
        root,
        body.path,
        body.query,
        checkActive,
        !("caseSensitive" in body) || body.caseSensitive === true,
        { headingContext: true },
      );
      checkActive();
      store.recordFileActivity(id, "search", body.path, null);
      return json(result);
    }
    const listing = action === "entries";
    const n = listing ? ("offset" in body ? body.offset : 0) : "start" in body ? body.start : 1;
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < (listing ? 0 : 1))
      throw new WorkspaceError(400, "invalid_range");
    const version = "version" in body ? body.version : undefined;
    if (version !== undefined && (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)))
      throw new WorkspaceError(400, "invalid_version");
    const count = action === "file" && "count" in body ? body.count : 80;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1 || count > 80)
      throw new WorkspaceError(400, "invalid_range");
    const context = "context" in body ? body.context : false;
    if (typeof context !== "boolean" || (context && (action !== "file" || !version)))
      throw new WorkspaceError(400, "invalid_range");
    const result = listing
      ? await listEntries(root, body.path, n)
      : await readLines(root, body.path, n, version, count, context);
    checkActive();
    if ("start" in result)
      store.recordFileActivity(
        id,
        "file",
        body.path,
        null,
        result.total ? result.start : null,
        result.total ? result.end : null,
      );
    else store.recordFileActivity(id, "entries", body.path, null);
    return json(result);
  } catch (e) {
    const code = e && typeof e === "object" && "code" in e ? String(e.code) : "";
    let error = e;
    if (["ENOENT", "ENOTDIR", "ESTALE"].includes(code)) error = new WorkspaceError(404, "path_unavailable");
    if (["EACCES", "EPERM", "ELOOP"].includes(code)) error = new WorkspaceError(403, "outside_workspace");
    if (action === "entries" || action === "file" || action === "search" || action === "attach")
      store.recordFileActivity(
        id,
        action,
        null,
        error instanceof WorkspaceError ? error.message : "internal_error",
      );
    throw error;
  }
}
