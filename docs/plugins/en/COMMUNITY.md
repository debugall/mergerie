# Built-in and third-party plugins

> Version française : [../COMMUNITY.md](../COMMUNITY.md)

Nothing is downloaded automatically, and Mergerie does not check a plugin's code: read it before
enabling it.

## Built-in (shipped with Mergerie)

| Plugin | Role | Permissions | apiVersion |
|---|---|---|---|
| `hello` (`plugins/hello/`, disabled by default) | the minimal plugin produced by the generator: logs events, exposes one setting | events, settings, db, http, ui.tab | 1 |

## Third-party

A third-party plugin lives in its own git repository and is installed from *Settings → Plugins* by its
address. Mergerie keeps no list of them: to make yours known, see
[PUBLISHING.md](./PUBLISHING.md#making-your-plugin-known).
