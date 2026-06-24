// Drop real captioner plugins in this folder. Keep this file as a tiny example.
// Return [] to stay inactive.
module.exports = {
  id: "example-disabled",
  label: "Example disabled captioner",
  async caption() {
    return [];
  }
};
