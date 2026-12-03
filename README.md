# NEEO Home Assistant Bridge

A Home Assistant app (add-on) that turns Home Assistant rooms, lights, shades and TVs into devices on a NEEO Brain.

Add this repository in Home Assistant under **Settings → Apps → App store → ⋮ → Repositories**, then install **NEEO Bridge**. See [neeo_bridge/DOCS.md](neeo_bridge/DOCS.md) for configuration.

Run the end-to-end test (fake Home Assistant + fake Brain):

```bash
(cd neeo_bridge/app && npm ci) && node test/harness.js
```
