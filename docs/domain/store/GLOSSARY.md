# Store

What Sennit keeps on the person's machine and where: the local store, the projects the person added, their settings, and the artifacts Sennit produces, which stay outside the users' repos.

## Where things live

**Local store**: Everything Sennit keeps for a person on their own machine: their settings, projects, sessions and their conversations, and the artifacts of their features. It lives in Sennit home, not in any project's repo.
_Avoid_: data folder, app data, storage, persistence

**Sennit home**: The one folder where the local store lives, in the same place on every operating system unless the person sets another place. Development and tests use their own scratch folders so they never touch a real person's home.
_Avoid_: data dir, config dir, `.sennit`

**Database**: The single file in Sennit home that holds nearly all of the local store. The raw logs and the instance file are the only things kept as separate files.
_Avoid_: db, sqlite file, JSON store

**Raw log**: A session's capped debug record of the raw messages exchanged with Claude Code, kept as a file beside the database. Nothing reads it except a person debugging, and it is removed with its session.
_Avoid_: raw.jsonl, debug dump, frames

**Instance file**: The small file in Sennit home by which a second launch of Sennit finds the Sennit that is already running. It is how Sennit keeps to one running instance per machine.
_Avoid_: lock file, server.json

## What it holds

**Project**: A folder on the person's machine, usually a git repo, that the person added to Sennit. Sessions and features are grouped under a project, and the project keeps its place in the person's list.
_Avoid_: repo, workspace, folder

**Settings**: The person's own configuration, kept as one document: gates, defaults, notifications, how long idle sessions wait before sleeping, the path of the Claude binary, appearance, and a cached copy of Claude's models and account. They are personal and never shared through a repo.
_Avoid_: preferences, config

**Artifact**: A non-code document that Sennit or its agents produce while working, such as a spec, a plan, a task, a review or a feature's starting text. Artifacts are kept in the local store and are not committed to the project's repo.
_Avoid_: document, output, file

## Changing and moving the store

**Migration**: A numbered step that changes the shape of the database, run in order when Sennit starts. The database remembers which step it has reached.
_Avoid_: schema change, upgrade

**Database backup**: A copy of the database that Sennit makes before running migrations on a database that already holds data. Only the most recent few are kept.
_Avoid_: snapshot, dump

**Import**: The one-time copy of a person's older store of loose JSON files into the database, done on the first start of a version that has one. The old files are left where they were and never read again.
_Avoid_: migration, conversion, upgrade

## Adding a project

**Folder picker**: The operating system's own folder dialog, opened by Sennit's server on the person's machine so they can pick a project's folder instead of typing its path. It is offered wherever the machine has a dialog to open.
_Avoid_: browse dialog, file chooser, folder browser
