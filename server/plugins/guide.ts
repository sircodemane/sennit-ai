export const PLUGIN_GUIDE = `How a Sennit plugin is built

Folder layout (your work folder):
- sennit-plugin.json at the root: the manifest.
- index.html at the root: the entry the person sees. Add any other files (scripts, styles, images, fonts) beside it, at most 500 files, 5 MB each, 20 MB in all.

Manifest, as JSON:
  { "name": "Diff viewer", "description": "One line about it", "abilities": ["files.read", "data"] }
name is required (60 characters at most); description, abilities and commands are optional. Abilities the plugin may use, and nothing else:
- files.read: read and list files in the person's project (read-only).
- files.write: write and delete files in the person's project.
- data: save and load small JSON values that belong to this plugin, per project.
- commands: run the commands the manifest declares, in the person's project.
- session: may be declared, but calls to it answer "not available yet".
The person decides, for each ability, whether it is allowed, asked about each time, or blocked.

Commands are declared in the manifest by name, each as its program and arguments:
  { "name": "Diff viewer", "abilities": ["commands"], "commands": { "diff": ["git", "diff", "--no-color", "main"] } }
A name is 1 to 40 letters, digits, - or _, starting with a letter or digit; each list has 1 to 100 non-empty parts; at most 50 commands.
A command runs with no shell, so there are no pipes, globbing, redirection or &&: write one program and its arguments. It runs in the project folder, is stopped after 60 seconds, and keeps 1 MB of each output. On Windows name an .exe: a .cmd such as npm cannot run without a shell, so run node with the script's path instead.
Every new or changed command (a different program or arguments) is asked about before it first runs, even when commands are allowed; renaming a command does not count as a change.
An approved command asks again after the plugin changes a script, a build file or a file the command names (and after any change at all, for a command that runs the project's code, such as a test runner or build tool).
Writing or deleting a git hook (.husky, .githooks, the hooks folder git is set to use, or a hook config such as lefthook.yml) always asks, even when files.write is allowed.

The frame has no network. It cannot fetch anything, so bundle any library as a file in the folder and load it with a relative path.
Sennit puts the plugin into one page: each <script src> and stylesheet <link> naming a file in the folder is inlined into index.html. So import between plugin files does not work: write one script, or bundle into one file. Other files named by src or href (images, fonts) load as data: URLs. A url() inside a stylesheet is not rewritten: write what it needs into the stylesheet as a data: URL.
Audio and video cannot play: the frame blocks every media source, data: URLs included.
To keep an inlined script from ending early, Sennit rewrites <!--, <script and </script inside it as escapes (<\\x21--, <\\x73cript, <\\/script). They mean the same in ordinary strings, templates and regular expressions, but not in String.raw text, so do not put those sequences in String.raw.

The page can call Sennit through a global named sennit. Every call returns a promise:
- sennit.files.read(path): the file's text. sennit.files.list(path): the folder's entries. Paths are relative to the project.
- sennit.files.write(path, content): writes text, a Uint8Array or an ArrayBuffer (512 KB at most), creating the folders it needs. sennit.files.remove(path): deletes a file (not a folder). Nothing inside a .git folder can be changed, a plugin cannot write through a link, and a path part with ":" or ending in a dot or space is refused.
- sennit.run(name): runs the command declared under that name and resolves to { exitCode, stdout, stderr, truncated }.
- sennit.data.get(key): the saved value, or undefined. sennit.data.set(key, value): saves a JSON value.
- sennit.theme: the colours and mode of Sennit, to match its look.
- sennit.context: which project the plugin is open in.

Steps: edit the files in your work folder with your normal tools, then call save_plugin to keep a version. The person opens the plugin themselves; you cannot open it for them.`
