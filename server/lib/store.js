const fs = require("fs/promises");
const path = require("path");
const {
  createId,
  ensureDir,
  isSafeId,
  nowIso,
  readJson,
  safeJoin,
  slugify,
  writeJson
} = require("./utils");

const ROOT = path.resolve(__dirname, "..", "..");
const DATA_ROOT = path.join(ROOT, "data");
const PROJECTS_ROOT = path.join(DATA_ROOT, "projects");
const JOBS_ROOT = path.join(DATA_ROOT, "jobs");
const LIBRARY_ROOT = path.join(DATA_ROOT, "library");

async function initStore() {
  await ensureDir(PROJECTS_ROOT);
  await ensureDir(JOBS_ROOT);
}

function projectDir(id) {
  if (!isSafeId(id)) throw Object.assign(new Error("Invalid project id"), { statusCode: 400 });
  return safeJoin(PROJECTS_ROOT, id);
}

function projectFile(id) {
  return path.join(projectDir(id), "project.json");
}

async function createProject(name = "Untitled cut") {
  const id = createId("prj");
  const dir = projectDir(id);
  const project = {
    id,
    name: String(name || "Untitled cut").trim() || "Untitled cut",
    slug: slugify(name),
    createdAt: nowIso(),
    updatedAt: nowIso(),
    assets: [],
    analysis: {
      beats: [],
      tempo: null,
      captioners: []
    },
    timeline: null,
    settings: {
      aspect: "16:9",
      width: 1280,
      height: 720,
      snapToBeats: true,
      burnCaptions: true
    },
    tagset: {
      tags: [],
      activeTags: [],
      disabled: {},
      protected: ["unclassified"],
      profile: "general",
      customInstructions: "",
      rebuiltAt: null
    },
    captioner: {
      profile: "general",
      customInstructions: "",
      protectedTags: [],
      captioners: ["scene-vlm", "sidecar", "filename"]
    }
  };
  await ensureDir(path.join(dir, "uploads", "video"));
  await ensureDir(path.join(dir, "uploads", "music"));
  await ensureDir(path.join(dir, "uploads", "caption"));
  await ensureDir(path.join(dir, "output"));
  await ensureDir(path.join(dir, "tmp"));
  await saveProject(project);
  return project;
}

async function listProjects() {
  await initStore();
  const entries = await fs.readdir(PROJECTS_ROOT, { withFileTypes: true }).catch(() => []);
  const projects = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const project = await readJson(path.join(PROJECTS_ROOT, entry.name, "project.json"), null);
    if (!project) continue;
    projects.push({
      id: project.id,
      name: project.name,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      assetCount: project.assets.length,
      hasTimeline: Boolean(project.timeline)
    });
  }
  projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return projects;
}

async function getProject(id) {
  const project = await readJson(projectFile(id), null);
  if (!project) throw Object.assign(new Error("Project not found"), { statusCode: 404 });
  return project;
}

async function saveProject(project) {
  project.updatedAt = nowIso();
  await writeJson(projectFile(project.id), project);
  return project;
}

function assetAbsPath(asset) {
  if (asset.libraryPath) return safeJoin(LIBRARY_ROOT, asset.libraryPath);
  if (asset.external) return asset.path;
  return safeJoin(PROJECTS_ROOT, asset.projectId, asset.path);
}

function outputPath(projectId, name) {
  return safeJoin(projectDir(projectId), "output", name);
}

function tmpPath(projectId, ...parts) {
  return safeJoin(projectDir(projectId), "tmp", ...parts);
}

function uploadPath(projectId, kind, fileName) {
  return safeJoin(projectDir(projectId), "uploads", kind, fileName);
}

async function removeProject(id) {
  const dir = projectDir(id);
  await fs.rm(dir, { recursive: true, force: true });
}

module.exports = {
  DATA_ROOT,
  JOBS_ROOT,
  LIBRARY_ROOT,
  PROJECTS_ROOT,
  ROOT,
  assetAbsPath,
  createProject,
  getProject,
  initStore,
  listProjects,
  outputPath,
  projectDir,
  removeProject,
  saveProject,
  tmpPath,
  uploadPath
};
