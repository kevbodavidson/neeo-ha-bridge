# NEEO Bridge

This app turns each Home Assistant **area** into a device on your NEEO Brain. It only includes entities that carry the **NEEO** label. Each area's device holds:

| Home Assistant entity | What the NEEO remote gets |
|---|---|
| Script / scene / button | One button (great as a recipe step or shortcut) |
| Light | On/off switch, brightness slider, On and Off buttons |
| Cover (shade) | Open / Close / Stop buttons and a position slider |
| Fan | On/off switch and a speed slider |
| Switch / input_boolean | On/off switch |
| Media player | On / Off / Mute buttons, volume slider, status text |

State is two-way: if you change a light in Home Assistant, the switches and sliders on the remote follow.

## Configuration

- **label**: the label ID to look for (default `neeo`).
- **brains**: the IP address of each NEEO Brain, e.g. `192.168.1.50`. You can find it in the NEEO app under *Settings → NEEO Brain*. Leave it empty to auto-discover, but that only finds **one** Brain. If you have two, list both.
- **advertise_ip**: the address the Brain uses to call back. Leave it empty and the app picks the Home Assistant address on the Brain's subnet.
- **port**: the first port the bridge listens on (each extra Brain uses the next port).
- **area_overrides**: `entity_id=area_id` lines for entities whose device lives in another area (for example, a Bond fan that sits in the rack).

- **tvs**: TVs to add as real NEEO TV devices. Each one has these fields:
  - `name`: what the device is called on the NEEO.
  - `remote`: the HA `remote` entity that receives the keys (the built-in Samsung integration's remote works best).
  - `power_on` / `power_off`: the entities to turn on and off (SmartThings is the reliable way to wake a sleeping Samsung).
  - `inputs`: the media_player whose source list becomes the INPUT buttons.
  - `state`: the entity whose on/off state the Brain shows.
  - `art_mode`: a script, or a `samsungtv_smart` media_player, for Frame Art Mode.
  - `matrix_outputs` / `matrix_sources` / `matrix_service`: optional HDMI matrix sources for this TV. Example: `matrix_outputs: "5,8"` and `matrix_sources: "1=Google TV 1;2=Google TV 2;3=Magic Mirror"`. Each source becomes a button, and a **Matrix Sources** list that opens on its own page when you add it as a shortcut. `matrix_service` defaults to `pyscript.orei_set_route` and is called with `input_id` and `output_id`. Each source gets an icon in the list, picked from its name (Google, mirror, dashboard, cameras, HDMI…); set one yourself with `|mdi:<icon>`, e.g. `3=Magic Mirror|mdi:mirror`.

## One device per light and per shade

Every labelled light becomes **HA <name> Lights**, and every labelled shade becomes **HA <name> Shade**. Add the ones you want to any room.

- **Light:** Power switch, Brightness slider, Dim − / Bright +, a Warm ↔ Cool slider and a Color slider (when the light supports them), and color presets. Hard keys: ▲▼ and volume dim and brighten, ◀▶ make it warmer or cooler, OK toggles.
- **Shade:** Height slider, Open / Close / Stop, and 25% / 50% / 75% buttons. Hard keys: ▲ open, ▼ close, OK stop, ◀▶ move 10%.
- **light_style**: `lights` (the default) lists each light with the remote's lights (on/off and brightness) and adds a companion **HA <name> Color** device with the Color Picker grid, a color preview and every slider. `tile` makes each light a single media-player device instead.

## Shades on the arrow keys

Every room with a labelled cover also gets an **HA <room> Shades** device. Make a recipe with it as the main device. In that recipe, ▲ opens all the room's shades, ▼ closes them, OK stops them, and ◀ / ▶ move them 20% at a time. Starting or ending the recipe never moves the shades.

## TVs on the hard keys

Make a recipe with **HA <TV name>** as the main device. The remote's volume, mute, channel, arrow, OK, back, menu and play/pause keys then go to the TV through Home Assistant.

## Adding the rooms to the remote

1. Start the app and check the log for `Ready`.
2. In the NEEO app, go to **Add Device**, search for **Home Assistant**, and pick **HA Living Room** (and so on).
3. Use the buttons in recipes. For example, add *Watch TV* as the first step of a "Watch TV" recipe, or add the shade and light controls as recipe shortcuts.

## Changing what's on the remote

Add or remove the **NEEO** label on an entity, or move it to another area. The app notices within about 10 seconds and bumps its driver version. The Brain then offers to update the device. If a new button doesn't appear, delete the HA device on the NEEO side and add it again.
