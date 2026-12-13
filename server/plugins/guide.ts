export const PLUGIN_GUIDE = `How a Sennit plugin is built

Folder layout (your work folder):
- sennit-plugin.json at the root: the manifest.
- index.html at the root: the entry the person sees. Add any other files (scripts, styles, images, fonts) beside it, at most 500 files, 5 MB each, 20 MB in all.

Manifest, as JSON:
  { "name": "Diff viewer", "description": "One line about it", "abilities": ["files.read", "data"] }
name is required (60 characters at most); description and abilities are optional. Abilities the plugin may use, and nothing else:
- files.read: read and list files in the person's project (read-only).
- data: save and load small JSON values that belong to this plugin, per project.
- files.write, commands, session: may be declared, but calls to them answer "not available yet".
The person decides, for each ability, whether it is allowed, asked about each time, or blocked.

The frame has no network. It cannot fetch anything, so bundle any library as a file in the folder and load it with a relative path.
Sennit puts the plugin into one page: each <script src> and stylesheet <link> naming a file in the folder is inlined into index.html. So import between plugin files does not work: write one script, or bundle into one file. Other files named by src or href (images, fonts) load as data: URLs. A url() inside a stylesheet is not rewritten: write what it needs into the stylesheet as a data: URL.
Audio and video cannot play: the frame blocks every media source, data: URLs included.
To keep an inlined script from ending early, Sennit rewrites <!--, <script and </script inside it as escapes (<\\x21--, <\\x73cript, <\\/script). They mean the same in ordinary strings, templates and regular expressions, but not in String.raw text, so do not put those sequences in String.raw.

The page can call Sennit through a global named sennit. Every call returns a promise:
- sennit.files.read(path): the file's text. sennit.files.list(path): the folder's entries. Paths are relative to the project.
- sennit.data.get(key): the saved value, or undefined. sennit.data.set(key, value): saves a JSON value.
- sennit.theme: the colours and mode of Sennit, to match its look.
- sennit.context: which project the plugin is open in.

Steps: edit the files in your work folder with your normal tools, then call save_plugin to keep a version. The person opens the plugin themselves; you cannot open it for them.`
