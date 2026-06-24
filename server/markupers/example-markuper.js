// Drop real markuper plugins in this folder (server/markupers/*.js).
// Rename this file to activate a custom content-theme classifier.
// Return { tags: string[], segments?: {start:number,end:number,tags?:string[],label?:string}[], description?: string }

module.exports = {
  id: "example-theme-classifier",
  label: "Example theme classifier (disabled by default)",
  async markup({ asset }) {
    const name = String(asset.originalName || asset.name || "").toLowerCase();
    if (name.includes("demo") || name.includes("example")) {
      return {
        tags: ["demo", "tutorial"],
        description: "Example tags for demo assets."
      };
    }
    return { tags: [] };
  }
};