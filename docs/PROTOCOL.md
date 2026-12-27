# Protocol coverage

The numbers below come from `src/protocol/opcodes.js` and the per-extension
constant files under `src/protocol/`. Names follow the installed Xorg headers,
so they are the wire values, not the prose from a specification PDF.

## Connection

- Setup, setup-failure, setup-authenticate.
- Byte order is per connection. `reader`/`writer` take a `little` flag.
- Auth: MIT-MAGIC-COOKIE-1 against an Xauthority file, or `-noauth`.
- BIG-REQUESTS framing lives in `src/server/connection.js`.

## Core requests implemented

The handler table is `src/server/core/index.js`, built from the `*_HANDLERS`
maps. It contains 102 opcodes. Each entry is `opcode Name`.

| Opcode | Request | Handler file |
| --- | --- | --- |
| 1 | CreateWindow | `core/windows.js` |
| 2 | ChangeWindowAttributes | `core/windows.js` |
| 3 | GetWindowAttributes | `core/windows.js` |
| 4 | DestroyWindow | `core/windows.js` |
| 5 | DestroySubwindows | `core/windows.js` |
| 6 | ChangeSaveSet | `core/misc.js` (accepted; windows are not retained) |
| 7 | ReparentWindow | `core/windows.js` |
| 8 | MapWindow | `core/windows.js` |
| 9 | MapSubwindows | `core/windows.js` |
| 10 | UnmapWindow | `core/windows.js` |
| 11 | UnmapSubwindows | `core/windows.js` |
| 12 | ConfigureWindow | `core/windows.js` |
| 13 | CirculateWindow | `core/windows.js` |
| 14 | GetGeometry | `core/windows.js` |
| 15 | QueryTree | `core/windows.js` |
| 16 | InternAtom | `core/atoms.js` |
| 17 | GetAtomName | `core/atoms.js` |
| 18 | ChangeProperty | `core/atoms.js` |
| 19 | DeleteProperty | `core/atoms.js` |
| 20 | GetProperty | `core/atoms.js` |
| 21 | ListProperties | `core/atoms.js` |
| 22 | SetSelectionOwner | `core/selection.js` |
| 23 | GetSelectionOwner | `core/selection.js` |
| 24 | ConvertSelection | `core/selection.js` |
| 25 | SendEvent | `core/misc.js` |
| 26 | GrabServer | `core/misc.js` (accepted; no global server lock) |
| 27 | UngrabServer | `core/misc.js` (accepted) |
| 38 | QueryPointer | `core/input.js` |
| 39 | GetMotionEvents | `core/input.js` |
| 40 | TranslateCoordinates | `core/input.js` |
| 41 | WarpPointer | `core/input.js` |
| 42 | SetInputFocus | `core/input.js` |
| 43 | GetInputFocus | `core/input.js` |
| 44 | QueryKeymap | `core/input.js` |
| 45 | OpenFont | `core/fonts.js` |
| 46 | CloseFont | `core/fonts.js` |
| 48 | QueryTextExtents | `core/fonts.js` |
| 49 | ListFonts | `core/fonts.js` |
| 50 | ListFontsWithInfo | `core/fonts.js` |
| 51 | SetFontPath | `core/fonts.js` |
| 52 | GetFontPath | `core/fonts.js` |
| 53 | CreatePixmap | `core/draw.js` |
| 54 | FreePixmap | `core/draw.js` |
| 55 | CreateGC | `core/draw.js` |
| 56 | ChangeGC | `core/draw.js` |
| 57 | CopyGC | `core/draw.js` |
| 58 | SetDashes | `core/draw.js` |
| 59 | SetClipRectangles | `core/draw.js` |
| 60 | FreeGC | `core/draw.js` |
| 61 | ClearArea | `core/draw.js` |
| 62 | CopyArea | `core/draw.js` |
| 63 | CopyPlane | `core/draw.js` |
| 64 | PolyPoint | `core/draw_paths.js` |
| 65 | PolyLine | `core/draw_paths.js` |
| 66 | PolySegment | `core/draw_paths.js` |
| 67 | PolyRectangle | `core/draw_paths.js` |
| 68 | PolyArc | `core/draw_paths.js` |
| 69 | FillPoly | `core/draw_paths.js` |
| 70 | PolyFillRectangle | `core/draw_paths.js` |
| 71 | PolyFillArc | `core/draw_paths.js` |
| 72 | PutImage | `core/draw.js` |
| 73 | GetImage | `core/draw.js` |
| 74 | PolyText8 | `core/draw_text.js` |
| 75 | PolyText16 | `core/draw_text.js` |
| 76 | ImageText8 | `core/draw_text.js` |
| 77 | ImageText16 | `core/draw_text.js` |
| 78 | CreateColormap | `core/colormap.js` |
| 79 | FreeColormap | `core/colormap.js` |
| 80 | CopyColormapAndFree | `core/colormap.js` |
| 81 | InstallColormap | `core/colormap.js` |
| 82 | UninstallColormap | `core/colormap.js` |
| 83 | ListInstalledColormaps | `core/colormap.js` |
| 84 | AllocColor | `core/colormap.js` |
| 85 | AllocNamedColor | `core/colormap.js` |
| 86 | AllocColorCells | `core/colormap.js` |
| 87 | AllocColorPlanes | `core/colormap.js` |
| 88 | FreeColors | `core/colormap.js` |
| 89 | StoreColors | `core/colormap.js` |
| 90 | StoreNamedColor | `core/colormap.js` |
| 91 | QueryColors | `core/colormap.js` |
| 92 | LookupColor | `core/colormap.js` |
| 93 | CreateCursor | `core/cursor.js` |
| 94 | CreateGlyphCursor | `core/cursor.js` |
| 95 | FreeCursor | `core/cursor.js` |
| 96 | RecolorCursor | `core/cursor.js` |
| 97 | QueryBestSize | `core/misc.js` |
| 98 | QueryExtension | `core/misc.js` |
| 99 | ListExtensions | `core/misc.js` |
| 100 | ChangeKeyboardMapping | `core/keyboard.js` |
| 101 | GetKeyboardMapping | `core/keyboard.js` |
| 102 | ChangeKeyboardControl | `core/keyboard.js` |
| 103 | GetKeyboardControl | `core/keyboard.js` |
| 104 | Bell | `core/input.js` |
| 105 | ChangePointerControl | `core/keyboard.js` |
| 106 | GetPointerControl | `core/keyboard.js` |
| 107 | SetScreenSaver | `core/misc.js` |
| 108 | GetScreenSaver | `core/misc.js` |
| 109 | ChangeHosts | `core/hosts.js` |
| 110 | ListHosts | `core/hosts.js` |
| 111 | SetAccessControl | `core/hosts.js` |
| 112 | SetCloseDownMode | `core/misc.js` |
| 113 | KillClient | `core/misc.js` |
| 114 | RotateProperties | `core/atoms.js` |
| 115 | ForceScreenSaver | `core/misc.js` |
| 116 | SetPointerMapping | `core/keyboard.js` |
| 117 | GetPointerMapping | `core/keyboard.js` |
| 118 | SetModifierMapping | `core/keyboard.js` |
| 119 | GetModifierMapping | `core/keyboard.js` |
| 127 | NoOperation | `core/misc.js` |

Not implemented: none of the requests above. `opcodes.js` defines no constants
for 28-37 or 120-126, so those cannot be dispatched by name.

Transport is not part of the wire format: the same codec runs over
`/tmp/.X11-unix/XN` and over TCP (`-listen tcp`, port `6000 + display`).
`ChangeHosts`/`ListHosts`/`SetAccessControl` are the `xhost` surface; see
[NETWORK.md](./NETWORK.md).

Drawables are recorded in server state and pixel-changing requests enqueue
damage. Font requests answer from the built-in fixed metrics and are otherwise
inert.

## Events

`KeyPress`, `KeyRelease`, `ButtonPress`, `ButtonRelease`, `MotionNotify`,
`EnterNotify`, `LeaveNotify`, `FocusIn`, `FocusOut`, `KeymapNotify`, `Expose`,
`GraphicsExpose`, `NoExpose`, `VisibilityNotify`, `CreateNotify`, `DestroyNotify`,
`UnmapNotify`, `MapNotify`, `MapRequest`, `ReparentNotify`, `ConfigureNotify`,
`ConfigureRequest`, `GravityNotify`, `ResizeRequest`, `CirculateNotify`,
`CirculateRequest`, `PropertyNotify`, `SelectionClear`, `SelectionRequest`,
`SelectionNotify`, `ColormapNotify`, `ClientMessage`, `MappingNotify`,
`GenericEvent`.

## Extensions

Registry order is `src/protocol/extensions.js`; majors are assigned from 128 in
that order by `src/server/extensions.js`. Versions are the advertised server
versions. "First event/error" is the registry value (0 means the extension
allocates none).

### BIG-REQUESTS

- Wire name: `BIG-REQUESTS`, version 0.0, first event 0, first error 0.
- Implemented: 0 `Enable`.
- Not implemented: none (the registry defines only `Enable`).

### XFIXES

- Wire name: `XFIXES`, version 6.0, first event 87, first error 151.
- Implemented: 0 `QueryVersion`, 1 `ChangeSaveSet`, 2 `SelectSelectionInput`,
  3 `SelectCursorInput`, 4 `GetCursorImage`, 5 `CreateRegion`,
  6 `CreateRegionFromBitmap`, 7 `CreateRegionFromWindow`,
  8 `CreateRegionFromGC`, 9 `CreateRegionFromPicture`, 10 `DestroyRegion`,
  11 `SetRegion`, 12 `CopyRegion`, 13 `UnionRegion`, 14 `IntersectRegion`,
  15 `SubtractRegion`, 16 `InvertRegion`, 17 `TranslateRegion`,
  18 `RegionExtents`, 19 `FetchRegion`, 20 `SetGCClipRegion`,
  21 `SetWindowShapeRegion`, 22 `SetPictureClipRegion`, 23 `SetCursorName`,
  24 `GetCursorName`, 25 `GetCursorImageAndName`, 26 `ChangeCursor`,
  27 `ChangeCursorByName`, 28 `ExpandRegion`, 29 `HideCursor`,
  30 `ShowCursor`, 31 `CreatePointerBarrier`, 32 `DestroyPointerBarrier`,
  33 `SetClientDisconnectMode`, 34 `GetClientDisconnectMode`.
- Not implemented: none.
- `ChangeSaveSet` records per-client members on `client.saveSet`; the
  disconnect path does not yet reparent them before teardown.
- `GetCursorImage` and `GetCursorImageAndName` reply with the active cursor
  pixels (premultiplied ARGB CARD32s) and a serial that changes when the
  cursor image changes.
- `SetGCClipRegion` writes the GC clip rectangles and origin; `SetPictureClipRegion`
  writes the picture clip rectangles, origin and clip-mask reset.
- `SelectSelectionInput` and `SelectCursorInput` record subscriptions, but
  `SelectionNotify` and `CursorNotify` events are not emitted yet.

### DAMAGE

- Wire name: `DAMAGE`, version 1.1, first event 91, first error 159.
- Implemented: 0 `QueryVersion`, 1 `Create`, 2 `Destroy`, 3 `Subtract`, 4 `Add`.
- Not implemented: none.

### XInputExtension

- Wire name: `XInputExtension`, version 2.4, first event 65, first error 80.
- Implemented: 1 `GetExtensionVersion`, 2 `ListInputDevices`, 3 `OpenDevice`,
  4 `CloseDevice`, 40 `XIQueryPointer`, 41 `XIWarpPointer`, 42 `XIChangeCursor`,
  43 `XIChangeHierarchy`, 44 `XISetClientPointer`, 45 `XIGetClientPointer`,
  46 `XISelectEvents`, 47 `XIQueryVersion`, 48 `XIQueryDevice`,
  49 `XISetFocus`, 50 `XIGetFocus`, 51 `XIGrabDevice`, 52 `XIUngrabDevice`,
  53 `XIAllowEvents`, 54 `XIPassiveGrabDevice`, 55 `XIPassiveUngrabDevice`,
  56 `XIListProperties`, 57 `XIChangeProperty`, 58 `XIDeleteProperty`,
  59 `XIGetProperty`, 60 `XIGetSelectedEvents`.
- Not implemented: 5-39 (`SetDeviceMode` through `ListDeviceProperties`) and
  61 `XIBarrierReleasePointer`.

`XIChangeHierarchy` implements `AddMaster` (a pointer/keyboard pair),
`RemoveMaster` (the paired master and slaves are detached), `AttachSlave` and
`DetachSlave`, and emits `HierarchyChanged`/`DeviceChanged`. Physical evdev
nodes appear as real slave devices (ids >= 6) with names, button/key/valuator
classes, Scroll/Touch/Gesture classes and properties; hotplug add/remove emits
the hierarchy events and releases held input. `XISelectEvents` and raw events
match device ids/source ids. Input routing still targets the core
pointer/keyboard pair; Touch/Gesture events, pointer barriers and
`XIBarrierReleasePointer` (61) are not emitted yet.

### DRI3

- Wire name: `DRI3`, version 1.4, first event 92, first error 160.
- Implemented: 0 `QueryVersion`, 1 `Open`, 2 `PixmapFromBuffer`,
  3 `BufferFromPixmap`, 4 `FenceFromFD`, 5 `FDFromFence`,
  6 `GetSupportedModifiers`, 7 `PixmapFromBuffers`, 8 `BuffersFromPixmap`,
  9 `SetDRMDeviceInUse`, 10 `ImportSyncobj`, 11 `FreeSyncobj`.
- Not implemented: none.
- Imported fds are owned exactly once by their record (a duplicated descriptor
  is handed to Vulkan because NVIDIA closes the fd passed to
  `VkImportMemoryFdInfoKHR`); release closes it regardless of reported size.

### RENDER

- Wire name: `RENDER`, version 0.11, first event 0, first error 144.
- Implemented: 0 `QueryVersion`, 1 `QueryPictFormats`, 2 `QueryPictIndexValues`,
  4 `CreatePicture`, 5 `ChangePicture`, 6 `SetPictureClipRectangles`,
  7 `FreePicture`, 8 `Composite`, 10 `Trapezoids`, 11 `Triangles`,
  12 `TriStrip`, 13 `TriFan`, 17 `CreateGlyphSet`, 18 `ReferenceGlyphSet`,
  19 `FreeGlyphSet`, 20 `AddGlyphs`, 22 `FreeGlyphs`, 23 `CompositeGlyphs8`,
  24 `CompositeGlyphs16`, 25 `CompositeGlyphs32`, 26 `FillRectangles`,
  27 `CreateCursor`, 28 `SetPictureTransform`, 29 `QueryFilters`,
  30 `SetPictureFilter`, 33 `CreateSolidFill`, 34 `CreateLinearGradient`,
  35 `CreateRadialGradient`, 36 `CreateConicalGradient`.
- Not implemented: 3 `QueryDithers`, 9 `Scale`, 14 `ColorTrapezoids`,
  15 `ColorTriangles`, 21 `AddGlyphsFromPicture`, 31 `CreateAnimCursor`,
  32 `AddTraps`. Transforms are axis-aligned; filters are accepted and
  propagated while sampling stays nearest/bilinear; alpha maps are basic.

### PRESENT

- Wire name: `PRESENT`, version 1.4, first event 94, first error 162.
- Implemented: 0 `QueryVersion`, 1 `Pixmap`, 2 `NotifyMSC`, 3 `SelectInput`,
  4 `QueryCapabilities`, 5 `PixmapSynced`.
- Not implemented: none.

### SHAPE

- Wire name: `SHAPE`, version 1.1, first event 64, first error 137.
- Implemented: 0 `QueryVersion`, 1 `Rectangles`, 2 `Mask`, 3 `Combine`,
  4 `Offset`, 5 `QueryExtents`, 6 `SelectInput`, 7 `InputSelected`,
  8 `GetRectangles`.
- Not implemented: none.
- Shapes are stored per window/kind as explicit rectangle sets or unset. Shape
  coordinates are relative to the window's content origin; the default bounding
  shape is the outer box (including `borderWidth`), the default clip shape is the
  content rectangle, and the default input shape follows the bounding shape.
  ShapeMask reads depth-1 pixmap bits and clips to the content bounds; changes
  emit `ShapeNotify` (event base + 0) to selecting clients, damage the window
  and its ancestors, and resynchronise pointer focus and cursor. The compositor
  clips content, border and children to `bounding ∩ clip` and rejects shaped
  windows from direct scanout.

### Composite

- Wire name: `Composite`, version 0.4, first event 0, first error 0.
- Implemented: 0 `QueryVersion`, 1 `RedirectWindow`, 2 `RedirectSubwindows`,
  3 `UnredirectWindow`, 4 `UnredirectSubwindows`,
  5 `CreateRegionFromBorderClip`, 6 `NameWindowPixmap`, 7 `GetOverlayWindow`,
  8 `ReleaseOverlayWindow`.
- Not implemented: none (requests are accepted).
- Redirected windows have no redirect backing storage and `NameWindowPixmap`
  returns an unlinked pixmap; external compositors and window-capture tools are
  not served. See `ROADMAP.md`.

### RANDR

- Wire name: `RANDR`, version 1.6, first event 89, first error 147.
- Implemented: 0 `QueryVersion`, 1 `OldGetScreenInfo`, 2 `SetScreenConfig`,
  3 `OldScreenChangeSelectInput`, 4 `SelectInput`, 5 `GetScreenInfo`,
  6 `GetScreenSizeRange`, 7 `SetScreenSize`, 8 `GetScreenResources`,
  9 `GetOutputInfo`, 10 `ListOutputProperties`, 11 `QueryOutputProperty`,
  12 `ConfigureOutputProperty`, 13 `ChangeOutputProperty`,
  14 `DeleteOutputProperty`, 15 `GetOutputProperty`, 20 `GetCrtcInfo`,
  21 `SetCrtcConfig`, 22 `GetCrtcGammaSize`, 23 `GetCrtcGamma`, 24 `SetCrtcGamma`,
  25 `GetScreenResourcesCurrent`, 27 `GetCrtcTransform`, 28 `GetPanning`,
  30 `SetOutputPrimary`, 31 `GetOutputPrimary`, 32 `GetProviders`,
  33 `GetProviderInfo`, 42 `GetMonitors` (12-14 accept the request as a no-op).
- Not implemented: 16-19 (mode create/destroy and output mode add/delete),
  26 `SetCrtcTransform`, 29 `SetPanning`, 34-41 (provider offload and property
  mutation), 43 `SetMonitor`, 44 `DeleteMonitor`, 45 `CreateLease`,
  46 `FreeLease`.

### MIT-SHM

- Wire name: `MIT-SHM`, version 1.2, first event 0, first error 0.
- Implemented: 0 `QueryVersion`, 1 `Attach`, 2 `Detach`, 3 `PutImage`,
  4 `GetImage`, 5 `CreatePixmap`, 6 `AttachFd`, 7 `CreateSegment`.
- Not implemented: none.

### SYNC

- Wire name: `SYNC`, version 3.1, first event 83, first error 139.
- Implemented: 0 `Initialize`, 1 `ListSystemCounters`, 2 `CreateCounter`,
  3 `SetCounter`, 4 `ChangeCounter`, 5 `QueryCounter`, 6 `DestroyCounter`,
  7 `Await`, 8 `CreateAlarm`, 9 `ChangeAlarm`, 10 `QueryAlarm`,
  11 `DestroyAlarm`, 12 `SetPriority`, 13 `GetPriority`, 14 `CreateFence`,
  15 `TriggerFence`, 16 `ResetFence`, 17 `DestroyFence`, 18 `QueryFence`,
  19 `AwaitFence`.
- Not implemented: none.

### XKEYBOARD

- Wire name: `XKEYBOARD`, version 1.0, first event 93, first error 161.
- Implemented: 0 `UseExtension`, 1 `SelectEvents`, 3 `Bell`, 4 `GetState`,
  5 `LatchLockState`, 6 `GetControls`, 7 `SetControls`, 8 `GetMap`,
  9 `SetMap`, 10 `GetCompatMap`, 11 `SetCompatMap`, 12 `GetIndicatorState`,
  13 `GetIndicatorMap`, 14 `SetIndicatorMap`, 15 `GetNamedIndicator`,
  16 `SetNamedIndicator`, 17 `GetNames`, 18 `SetNames`, 19 `GetGeometry`,
  20 `SetGeometry`, 21 `PerClientFlags`, 22 `ListComponents`,
  23 `GetKbdByName`, 24 `GetDeviceInfo`, 25 `SetDeviceInfo`,
  101 `SetDebuggingFlags`. The constant file defines no opcode 2.
- The keymap is compiled from libxkbcommon at startup (config, env or
  `/etc/default/keyboard`; see `XKB.md`) and served as real groups, types,
  symbols, actions, virtual modifiers and compat interpretations; `SetMap`,
  `SetCompatMap` and `SetControls` accept client uploads. `GetKbdByName` is a
  clean not-found reply (`setxkbmap` runtime switching is still open).

### GLX

- Wire name: `GLX`, version 1.4, first event 0, first error 0.
- Implemented: 3 `CreateContext`, 4 `DestroyContext`, 5 `MakeCurrent`,
  6 `IsDirect`, 7 `QueryVersion`, 11 `SwapBuffers`, 14 `GetVisualConfigs`,
  18 `QueryExtensionsString`, 19 `QueryServerString`, 21 `GetFBConfigs`,
  24 `CreateNewContext`, 26 `MakeContextCurrent`, 27 `CreatePbuffer`,
  28 `DestroyPbuffer`, 29 `GetDrawableAttributes`,
  30 `ChangeDrawableAttributes`, 31 `CreateWindow`, 40 `SwapInterval`.
- Not implemented: 1 `Render`, 2 `RenderLarge`, 8 `WaitGL`, 9 `WaitX`,
  10 `CopyContext`, 12 `UseXFont`, 13 `CreateGLXPixmap`,
  15 `DestroyGLXPixmap`, 16 `VendorPrivate`, 17 `VendorPrivateWithReply`,
  20 `ClientInfo`, 22 `CreatePixmap`, 23 `DestroyPixmap`, 25 `QueryContext`,
  32 `DestroyWindow`, 33 `SetClientInfoARB`, 34 `CreateContextAttribsARB`,
  35 `SetClientInfo2ARB`, 65536 `SwapIntervalSGI`.

### XTEST

- Wire name: `XTEST`, version 2.2, first event 0, first error 0.
- Implemented: 0 `GetVersion`, 1 `CompareCursor`, 2 `FakeInput`, 3 `GrabControl`.
- Not implemented: none.

### XC-MISC

- Wire name: `XC-MISC`, version 1.1, first event 0, first error 0.
- Implemented: 0 `GetVersion`, 1 `GetXIDRange`, 2 `GetXIDList`.
- Not implemented: none.

### Xinerama

- Wire name: `Xinerama`, version 1.1, first event 0, first error 0.
- Implemented: 0 `QueryVersion`, 1 `GetState`, 2 `GetScreenCount`,
  3 `GetScreenSize`, 4 `IsActive`, 5 `QueryScreens`.
- Not implemented: none.

### X-Resource

- Wire name: `X-Resource`, version 1.2, first event 0, first error 0.
- Implemented: 0 `QueryVersion`, 1 `QueryClients`, 2 `QueryClientResources`,
  3 `QueryClientPixmapBytes`, 4 `QueryClientIds`, 5 `QueryResourceBytes`.
- Not implemented: none.

### XFree86-VidModeExtension

- Wire name: `XFree86-VidModeExtension`, version 2.2, first event 0, first error 164.
- Implemented: 0 `QueryVersion`, 1 `GetModeLine`, 3 `SwitchMode`,
  6 `GetAllModeLines`, 14 `SetClientVersion`, 15 `SetGamma`, 16 `GetGamma`,
  20 `GetPermissions`.
- Not implemented: 2 `ModModeLine`, 4 `GetMonitor`, 5 `LockModeSwitch`,
  7 `AddModeLine`, 8 `DeleteModeLine`, 9 `ValidateModeLine`, 10 `SwitchToMode`,
  11 `GetViewPort`, 12 `SetViewPort`, 13 `GetDotClocks`, 17 `GetGammaRamp`,
  18 `SetGammaRamp`, 19 `GetGammaRampSize`.
- `GetModeLine` and `GetAllModeLines` report the active backend mode through
  `hooks.ext.vidmode.mode(state)` using the v2 52-byte reply and 48-byte mode
  records; gamma changes are stored and echoed without touching hardware.

A handler that reads an unknown minor opcode returns `BadRequest` with that
minor. Silence would make clients hang, so the default branch is always an
error.

## Resource ID allocation

Every client receives `base` and `mask`. A new resource takes
`base | (counter << shift)` with `counter` starting at 0, so the first ID equals
`base`. `mask` is `0x1fffff` for the first client and shifts down as clients
connect, exactly as Xorg does. Ownership is a mask comparison; there is no
per-client hash lookup.
