import { parentPort, workerData } from "node:worker_threads";
import { createWorkspaceApproval, WorkspaceApprovalStore } from "./workspace-approval.mjs";
import { readReviewedSerena, validateReviewedEntry } from "./serena-profile.mjs";
import { createFilesystemConfigurationService } from "../../../sandbox/filesystem-configuration.mjs";

// Filesystem-backed authority stays here, including synchronous legacy validators.
// No controller capability or execution operation is delegated to this worker.
const dialogs = new Map();
let sequence = 0;
const approval = workerData.kind === "approval" ? createWorkspaceApproval({ ...workerData.options, ...(workerData.options?.home ? { store: new WorkspaceApprovalStore(workerData.options.home) } : {}) }) : null;
const configuration = workerData.kind === "configuration" ? createFilesystemConfigurationService(workerData.options) : null;
parentPort.on("message", async message => {
  if (message.dialog !== undefined) { dialogs.get(message.dialog)?.(message.value); dialogs.delete(message.dialog); return; }
  const { id, method, args } = message;
  try {
    let value;
    if (method === "initialize") {
      const [data, retry] = args;
      const ctx = { ...data, isProjectTrusted: () => data.projectTrusted, ui: {
        notify(text, level) { parentPort.postMessage({ notify: text, level }); },
        confirm(title, text) {
          const dialog = ++sequence;
          return new Promise(resolve => { dialogs.set(dialog, resolve); parentPort.postMessage({ request: id, dialog, title, text }); });
        },
      } };
      await approval.initialize(ctx, retry);
      value = approval.load();
    } else if (method === "load") {
      const data = args[0];
      value = approval.load({ ...data, isProjectTrusted: () => data.projectTrusted });
    } else if (method === "inspection") {
      const [server, cwd, projectTrusted] = args;
      approval.validate(server);
      const entry = readReviewedSerena({ cwd, projectTrusted });
      value = { entry, launch: validateReviewedEntry(entry, cwd) };
    } else if (configuration) value = await configuration[method](...args);
    else value = await approval[method](...args);
    parentPort.postMessage({ id, value });
  } catch (error) { parentPort.postMessage({ id, error: { message: error.message, code: error.code } }); }
});
