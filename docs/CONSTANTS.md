# Protocol constants

Exported names and numeric values from every file in `src/protocol/`. Values are
transcribed from the source; shift expressions are shown evaluated. Files that
export functions or builders instead of constants are listed with their
exports and a note.

## `src/protocol/opcodes.js`

### `CORE` — request opcodes

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| CreateWindow | 1 | ChangeWindowAttributes | 2 |
| GetWindowAttributes | 3 | DestroyWindow | 4 |
| DestroySubwindows | 5 | ChangeSaveSet | 6 |
| ReparentWindow | 7 | MapWindow | 8 |
| MapSubwindows | 9 | UnmapWindow | 10 |
| UnmapSubwindows | 11 | ConfigureWindow | 12 |
| CirculateWindow | 13 | GetGeometry | 14 |
| QueryTree | 15 | InternAtom | 16 |
| GetAtomName | 17 | ChangeProperty | 18 |
| DeleteProperty | 19 | GetProperty | 20 |
| ListProperties | 21 | SetSelectionOwner | 22 |
| GetSelectionOwner | 23 | ConvertSelection | 24 |
| SendEvent | 25 | GrabServer | 26 |
| UngrabServer | 27 | QueryPointer | 38 |
| GetMotionEvents | 39 | TranslateCoordinates | 40 |
| WarpPointer | 41 | SetInputFocus | 42 |
| GetInputFocus | 43 | QueryKeymap | 44 |
| OpenFont | 45 | CloseFont | 46 |
| QueryTextExtents | 48 | ListFonts | 49 |
| ListFontsWithInfo | 50 | SetFontPath | 51 |
| GetFontPath | 52 | CreatePixmap | 53 |
| FreePixmap | 54 | CreateGC | 55 |
| ChangeGC | 56 | CopyGC | 57 |
| SetDashes | 58 | SetClipRectangles | 59 |
| FreeGC | 60 | ClearArea | 61 |
| CopyArea | 62 | CopyPlane | 63 |
| PolyPoint | 64 | PolyLine | 65 |
| PolySegment | 66 | PolyRectangle | 67 |
| PolyArc | 68 | FillPoly | 69 |
| PolyFillRectangle | 70 | PolyFillArc | 71 |
| PutImage | 72 | GetImage | 73 |
| PolyText8 | 74 | PolyText16 | 75 |
| ImageText8 | 76 | ImageText16 | 77 |
| CreateColormap | 78 | FreeColormap | 79 |
| CopyColormapAndFree | 80 | InstallColormap | 81 |
| UninstallColormap | 82 | ListInstalledColormaps | 83 |
| AllocColor | 84 | AllocNamedColor | 85 |
| AllocColorCells | 86 | AllocColorPlanes | 87 |
| FreeColors | 88 | StoreColors | 89 |
| StoreNamedColor | 90 | QueryColors | 91 |
| LookupColor | 92 | CreateCursor | 93 |
| CreateGlyphCursor | 94 | FreeCursor | 95 |
| RecolorCursor | 96 | QueryBestSize | 97 |
| QueryExtension | 98 | ListExtensions | 99 |
| ChangeKeyboardMapping | 100 | GetKeyboardMapping | 101 |
| ChangeKeyboardControl | 102 | GetKeyboardControl | 103 |
| Bell | 104 | ChangePointerControl | 105 |
| GetPointerControl | 106 | SetScreenSaver | 107 |
| GetScreenSaver | 108 | ChangeHosts | 109 |
| ListHosts | 110 | SetAccessControl | 111 |
| SetCloseDownMode | 112 | KillClient | 113 |
| RotateProperties | 114 | ForceScreenSaver | 115 |
| SetPointerMapping | 116 | GetPointerMapping | 117 |
| SetModifierMapping | 118 | GetModifierMapping | 119 |
| NoOperation | 127 | | |

### `EVENT`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| Error | 0 | KeyPress | 2 |
| KeyRelease | 3 | ButtonPress | 4 |
| ButtonRelease | 5 | MotionNotify | 6 |
| EnterNotify | 7 | LeaveNotify | 8 |
| FocusIn | 9 | FocusOut | 10 |
| KeymapNotify | 11 | Expose | 12 |
| GraphicsExpose | 13 | NoExpose | 14 |
| VisibilityNotify | 15 | CreateNotify | 16 |
| DestroyNotify | 17 | UnmapNotify | 18 |
| MapNotify | 19 | MapRequest | 20 |
| ReparentNotify | 21 | ConfigureNotify | 22 |
| ConfigureRequest | 23 | GravityNotify | 24 |
| ResizeRequest | 25 | CirculateNotify | 26 |
| CirculateRequest | 27 | PropertyNotify | 28 |
| SelectionClear | 29 | SelectionRequest | 30 |
| SelectionNotify | 31 | ColormapNotify | 32 |
| ClientMessage | 33 | MappingNotify | 34 |
| GenericEvent | 35 | | |

### `ERROR`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| Request | 1 | Value | 2 |
| Window | 3 | Pixmap | 4 |
| Atom | 5 | Cursor | 6 |
| Font | 7 | Match | 8 |
| Drawable | 9 | Access | 10 |
| Alloc | 11 | Colormap | 12 |
| GContext | 13 | IDChoice | 14 |
| Name | 15 | Length | 16 |
| Implementation | 17 | Last | 18 |

### `EVENT_MASK`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| NoEventMask | 0 | KeyPress | 1 |
| KeyRelease | 2 | ButtonPress | 4 |
| ButtonRelease | 8 | EnterWindow | 16 |
| LeaveWindow | 32 | PointerMotion | 64 |
| PointerMotionHint | 128 | Button1Motion | 256 |
| Button2Motion | 512 | Button3Motion | 1024 |
| Button4Motion | 2048 | Button5Motion | 4096 |
| ButtonMotion | 8192 | KeymapState | 16384 |
| Exposure | 32768 | VisibilityChange | 65536 |
| StructureNotify | 131072 | ResizeRedirect | 262144 |
| SubstructureNotify | 524288 | SubstructureRedirect | 1048576 |
| FocusChange | 2097152 | PropertyChange | 4194304 |
| ColormapChange | 8388608 | OwnerGrabButton | 16777216 |

### `CW`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| BackPixmap | 1 | BackPixel | 2 |
| BorderPixmap | 4 | BorderPixel | 8 |
| BitGravity | 16 | WinGravity | 32 |
| BackingStore | 64 | BackingPlanes | 128 |
| BackingPixel | 256 | OverrideRedirect | 512 |
| SaveUnder | 1024 | EventMask | 2048 |
| DontPropagate | 4096 | Colormap | 8192 |
| Cursor | 16384 | | |

### `GC`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| Function | 1 | PlaneMask | 2 |
| Foreground | 4 | Background | 8 |
| LineWidth | 16 | LineStyle | 32 |
| CapStyle | 64 | JoinStyle | 128 |
| FillStyle | 256 | FillRule | 512 |
| Tile | 1024 | Stipple | 2048 |
| TileStippleXOrigin | 4096 | TileStippleYOrigin | 8192 |
| Font | 16384 | SubwindowMode | 32768 |
| GraphicsExposures | 65536 | ClipXOrigin | 131072 |
| ClipYOrigin | 262144 | ClipMask | 524288 |
| DashOffset | 1048576 | DashList | 2097152 |
| ArcMode | 4194304 | | |

### Small enums

| Object | Name | Value |
| --- | --- | --- |
| `CLASS` | CopyFromParent | 0 |
| `CLASS` | InputOutput | 1 |
| `CLASS` | InputOnly | 2 |
| `WINDOW_CLASS` | CopyFromParent | 0 |
| `WINDOW_CLASS` | InputOutput | 1 |
| `WINDOW_CLASS` | InputOnly | 2 |
| `MAP_STATE` | Unmapped | 0 |
| `MAP_STATE` | Unviewable | 1 |
| `MAP_STATE` | Viewable | 2 |
| `STACK_MODE` | Above | 0 |
| `STACK_MODE` | Below | 1 |
| `STACK_MODE` | TopIf | 2 |
| `STACK_MODE` | BottomIf | 3 |
| `STACK_MODE` | Opposite | 4 |
| `ATOM` | None | 0 |
| `ATOM` | AnyPropertyType | 0 |
| `ATOM` | Primary | 1 |
| `ATOM` | Secondary | 2 |
| `ATOM` | Clipboard | 3 |
| `GRAB_MODE` | Sync | 0 |
| `GRAB_MODE` | Async | 1 |
| `GRAB_STATUS` | Success | 0 |
| `GRAB_STATUS` | AlreadyGrabbed | 1 |
| `GRAB_STATUS` | InvalidTime | 2 |
| `GRAB_STATUS` | NotViewable | 3 |
| `GRAB_STATUS` | Frozen | 4 |
| `ALLOW` | AsyncPointer | 0 |
| `ALLOW` | SyncPointer | 1 |
| `ALLOW` | ReplayPointer | 2 |
| `ALLOW` | AsyncKeyboard | 3 |
| `ALLOW` | SyncKeyboard | 4 |
| `ALLOW` | ReplayKeyboard | 5 |
| `ALLOW` | AsyncBoth | 6 |
| `ALLOW` | SyncBoth | 7 |
| `PROP_MODE` | Replace | 0 |
| `PROP_MODE` | Prepend | 1 |
| `PROP_MODE` | Append | 2 |
| `NOTIFY_MODE` | Normal | 0 |
| `NOTIFY_MODE` | Grab | 1 |
| `NOTIFY_MODE` | Ungrab | 2 |
| `NOTIFY_MODE` | WhileGrabbed | 3 |
| `NOTIFY_DETAIL` | Ancestor | 0 |
| `NOTIFY_DETAIL` | Virtual | 1 |
| `NOTIFY_DETAIL` | Inferior | 2 |
| `NOTIFY_DETAIL` | Nonlinear | 3 |
| `NOTIFY_DETAIL` | NonlinearVirtual | 4 |
| `NOTIFY_DETAIL` | Pointer | 5 |
| `NOTIFY_DETAIL` | PointerRoot | 6 |
| `NOTIFY_DETAIL` | None | 7 |
| `FOCUS` | None | 0 |
| `FOCUS` | PointerRoot | 1 |
| `PLACE_ON` | On | 0 |
| `PLACE_ON` | Off | 1 |
| `PLACE_ON` | Default | 2 |
| `VISIBILITY` | Unobscured | 0 |
| `VISIBILITY` | PartiallyObscured | 1 |
| `VISIBILITY` | FullyObscured | 2 |
| `CURSOR_SHAPE` | Cursor | 0 |
| `CURSOR_SHAPE` | Tile | 1 |
| `CURSOR_SHAPE` | Stipple | 2 |

## `src/protocol/extensions.js`

### `EXTENSIONS` registry

| Wire name | Version | events | errors | firstEvent | firstError |
| --- | --- | --- | --- | --- | --- |
| BIG-REQUESTS | 0.0 | 0 | 0 | 0 | 0 |
| XFIXES | 6.0 | 2 | 2 | 87 | 151 |
| DAMAGE | 1.1 | 1 | 1 | 91 | 159 |
| XInputExtension | 2.4 | 32 | 5 | 65 | 80 |
| DRI3 | 1.4 | 1 | 0 | 92 | 160 |
| RENDER | 0.11 | 0 | 5 | 0 | 144 |
| PRESENT | 1.4 | 3 | 0 | 94 | 162 |
| SHAPE | 1.1 | 1 | 0 | 64 | 137 |
| Composite | 0.4 | 0 | 0 | 0 | 0 |
| RANDR | 1.6 | 2 | 5 | 89 | 147 |
| MIT-SHM | 1.2 | 1 | 1 | 0 | 0 |
| SYNC | 3.1 | 2 | 3 | 83 | 139 |
| XKEYBOARD | 1.0 | 1 | 1 | 93 | 161 |
| GLX | 1.4 | 0 | 0 | 0 | 0 |
| XTEST | 2.2 | 0 | 0 | 0 | 0 |
| XC-MISC | 1.1 | 0 | 0 | 0 | 0 |
| Xinerama | 1.1 | 0 | 0 | 0 | 0 |
| X-Resource | 1.2 | 0 | 0 | 0 | 0 |

`EXTENSION_BY_NAME` is the same rows keyed by wire name.

## `src/protocol/composite.js`

### `COMPOSITE`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| QueryVersion | 0 | RedirectWindow | 1 |
| RedirectSubwindows | 2 | UnredirectWindow | 3 |
| UnredirectSubwindows | 4 | CreateRegionFromBorderClip | 5 |
| NameWindowPixmap | 6 | GetOverlayWindow | 7 |
| ReleaseOverlayWindow | 8 | | |

### `COMPOSITE_REDIRECT`

| Name | Value |
| --- | --- |
| Automatic | 0 |
| Manual | 1 |

Also exported: `COMPOSITE_NAME` (`'Composite'`), `COMPOSITE_VERSION`
(`{ major: 0, minor: 4 }`).

## `src/protocol/damage.js`

### `DAMAGE`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| QueryVersion | 0 | Create | 1 |
| Destroy | 2 | Subtract | 3 |
| Add | 4 | | |

### `DAMAGE_ERROR`, `DAMAGE_EVENT`, report levels

| Object | Name | Value |
| --- | --- | --- |
| `DAMAGE_ERROR` | BadDamage | 0 |
| `DAMAGE_EVENT` | Notify | 0 |
| `DAMAGE_REPORT_LEVEL` | BoundingBox | 0 |
| `DAMAGE_REPORT_LEVEL` | NonEmpty | 1 |
| `DAMAGE_NOTIFY_LEVEL` | RawRectangles | 0 |
| `DAMAGE_NOTIFY_LEVEL` | DeltaRectangles | 1 |
| `DAMAGE_NOTIFY_LEVEL` | BoundingBox | 2 |
| `DAMAGE_NOTIFY_LEVEL` | NonEmpty | 3 |

## `src/protocol/dri3.js`

### `DRI3`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| QueryVersion | 0 | Open | 1 |
| PixmapFromBuffer | 2 | BufferFromPixmap | 3 |
| FenceFromFD | 4 | FDFromFence | 5 |
| GetSupportedModifiers | 6 | PixmapFromBuffers | 7 |
| BuffersFromPixmap | 8 | SetDRMDeviceInUse | 9 |
| ImportSyncobj | 10 | FreeSyncobj | 11 |

### `DRI3_EVENT`, `DRI3_CAPABILITY`

| Object | Name | Value |
| --- | --- | --- |
| `DRI3_EVENT` | PresentCompleteNotify | 0 |
| `DRI3_CAPABILITY` | None | 0 |
| `DRI3_CAPABILITY` | Syncobj | 1 |

## `src/protocol/glx.js`

### `GLX`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| Render | 1 | RenderLarge | 2 |
| CreateContext | 3 | DestroyContext | 4 |
| MakeCurrent | 5 | IsDirect | 6 |
| QueryVersion | 7 | WaitGL | 8 |
| WaitX | 9 | CopyContext | 10 |
| SwapBuffers | 11 | UseXFont | 12 |
| CreateGLXPixmap | 13 | GetVisualConfigs | 14 |
| DestroyGLXPixmap | 15 | VendorPrivate | 16 |
| VendorPrivateWithReply | 17 | QueryExtensionsString | 18 |
| QueryServerString | 19 | ClientInfo | 20 |
| GetFBConfigs | 21 | CreatePixmap | 22 |
| DestroyPixmap | 23 | CreateNewContext | 24 |
| QueryContext | 25 | MakeContextCurrent | 26 |
| CreatePbuffer | 27 | DestroyPbuffer | 28 |
| GetDrawableAttributes | 29 | ChangeDrawableAttributes | 30 |
| CreateWindow | 31 | DestroyWindow | 32 |
| SetClientInfoARB | 33 | CreateContextAttribsARB | 34 |
| SetClientInfo2ARB | 35 | SwapInterval | 40 |
| SwapIntervalSGI | 65536 | | |

### `GLX_ERROR`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| BadContext | 0 | BadContextState | 1 |
| BadDrawable | 2 | BadPixmap | 3 |
| BadContextTag | 4 | BadCurrentWindow | 5 |
| BadRenderRequest | 6 | BadLargeRequest | 7 |
| UnsupportedPrivateRequest | 8 | BadFBConfig | 9 |
| BadPbuffer | 10 | BadCurrentDrawable | 11 |
| BadWindow | 12 | BadProfileARB | 13 |

### `GLX_EVENT`, `GLX_DRAWABLE`, `GLX_DRAWABLE_TYPE`, `GLX_RENDER_TYPE_BIT`

| Object | Name | Value |
| --- | --- | --- |
| `GLX_EVENT` | PbufferClobber | 0 |
| `GLX_EVENT` | BufferSwapComplete | 1 |
| `GLX_DRAWABLE` | Pixmap | 0x8021 |
| `GLX_DRAWABLE` | Window | 0x8022 |
| `GLX_DRAWABLE` | Pbuffer | 0x8023 |
| `GLX_DRAWABLE_TYPE` | Window | 1 |
| `GLX_DRAWABLE_TYPE` | Pixmap | 2 |
| `GLX_DRAWABLE_TYPE` | Pbuffer | 4 |
| `GLX_RENDER_TYPE_BIT` | RGBA | 1 |
| `GLX_RENDER_TYPE_BIT` | ColorIndex | 2 |

### `GLX_FBCONFIG`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| DontCare | 0xffffffff | BufferSize | 0x2 |
| Level | 0x3 | Rgba | 0x4 |
| DoubleBuffer | 0x5 | Stereo | 0x6 |
| AuxBuffers | 0x7 | RedSize | 0x8 |
| GreenSize | 0x9 | BlueSize | 0xa |
| AlphaSize | 0xb | DepthSize | 0xc |
| StencilSize | 0xd | AccumRedSize | 0xe |
| AccumGreenSize | 0xf | AccumBlueSize | 0x10 |
| AccumAlphaSize | 0x11 | ConfigCaveat | 0x20 |
| XVisualType | 0x22 | TransparentType | 0x23 |
| TransparentIndexValue | 0x24 | TransparentRedValue | 0x25 |
| TransparentGreenValue | 0x26 | TransparentBlueValue | 0x27 |
| TransparentAlphaValue | 0x28 | VisualID | 0x800b |
| Screen | 0x800c | NonConformantConfig | 0x800d |
| DrawableType | 0x8010 | RenderType | 0x8011 |
| XRenderable | 0x8012 | FBConfigID | 0x8013 |
| RGBA | 0x8014 | ColorIndexType | 0x8015 |
| MaxPbufferWidth | 0x8016 | MaxPbufferHeight | 0x8017 |
| MaxPbufferPixels | 0x8018 | OptimalPbufferWidthSgix | 0x8019 |
| OptimalPbufferHeightSgix | 0x801a | PreservedContents | 0x801b |
| LargestPbuffer | 0x801c | Width | 0x801d |
| Height | 0x801e | EventMask | 0x801f |
| Damaged | 0x8020 | Saved | 0x8021 |
| VisualSelectGroupSgix | 0x8028 | SwapMethodOml | 0x8060 |
| SampleBuffers | 0x186a0 | Samples | 0x186a1 |
| BindToTextureRgb | 0x20d0 | BindToTextureRgba | 0x20d1 |
| BindToMipmapTexture | 0x20d2 | BindToTextureTargets | 0x20d3 |
| YInverted | 0x20d4 | | |

### `GLX_VISUAL`, `GLX_STRING`

| Object | Name | Value |
| --- | --- | --- |
| `GLX_VISUAL` | None | 0x8000 |
| `GLX_VISUAL` | SlowConfig | 0x8001 |
| `GLX_VISUAL` | TrueColor | 0x8002 |
| `GLX_VISUAL` | DirectColor | 0x8003 |
| `GLX_VISUAL` | PseudoColor | 0x8004 |
| `GLX_VISUAL` | StaticColor | 0x8005 |
| `GLX_VISUAL` | GrayScale | 0x8006 |
| `GLX_VISUAL` | StaticGray | 0x8007 |
| `GLX_STRING` | Vendor | 0x1 |
| `GLX_STRING` | Version | 0x2 |
| `GLX_STRING` | Extensions | 0x3 |
| `GLX_SWAP_METHOD` | UndefinedOml | 0x8063 |
| `GLX_TEXTURE_TARGET` | Bit2D | 0x1 |
| `GLX_TEXTURE_TARGET` | BitRectangle | 0x2 |

## `src/protocol/mitshm.js`

### `MIT_SHM`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| QueryVersion | 0 | Attach | 1 |
| Detach | 2 | PutImage | 3 |
| GetImage | 4 | CreatePixmap | 5 |
| AttachFd | 6 | CreateSegment | 7 |

Also exported: `MIT_SHM_ERROR` (`BadSeg` 0), `MIT_SHM_EVENT` (`Completion` 0),
`MIT_SHM_NAME` (`'MIT-SHM'`), `MIT_SHM_VERSION` (`{ major: 1, minor: 2 }`).

## `src/protocol/present.js`

### `PRESENT`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| QueryVersion | 0 | Pixmap | 1 |
| NotifyMSC | 2 | SelectInput | 3 |
| QueryCapabilities | 4 | PixmapSynced | 5 |

### `PRESENT_EVENT`, `PRESENT_EVENT_MASK`, `PRESENT_COMPLETE_KIND`, `PRESENT_COMPLETE_MODE`

| Object | Name | Value |
| --- | --- | --- |
| `PRESENT_EVENT` | ConfigureNotify | 0 |
| `PRESENT_EVENT` | CompleteNotify | 1 |
| `PRESENT_EVENT` | IdleNotify | 2 |
| `PRESENT_EVENT` | RedirectNotify | 3 |
| `PRESENT_EVENT_MASK` | ConfigureNotify | 1 |
| `PRESENT_EVENT_MASK` | CompleteNotify | 2 |
| `PRESENT_EVENT_MASK` | IdleNotify | 4 |
| `PRESENT_EVENT_MASK` | RedirectNotify | 8 |
| `PRESENT_COMPLETE_KIND` | Pixmap | 0 |
| `PRESENT_COMPLETE_KIND` | NotifyMSC | 1 |
| `PRESENT_COMPLETE_MODE` | Copy | 0 |
| `PRESENT_COMPLETE_MODE` | Flip | 1 |
| `PRESENT_COMPLETE_MODE` | Skip | 2 |
| `PRESENT_COMPLETE_MODE` | SuboptimalCopy | 3 |

### `PRESENT_OPTION`

| Name | Value |
| --- | --- |
| None | 0 |
| Async | 1 |
| Copy | 2 |
| UST | 4 |
| Suboptimal | 8 |
| AsyncMayTear | 16 |

### `PRESENT_CAPABILITY`

| Name | Value |
| --- | --- |
| None | 0 |
| Async | 1 |
| Fence | 2 |
| UST | 4 |
| AsyncMayTear | 8 |
| Syncobj | 16 |

## `src/protocol/randr.js`

### `RANDR`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| QueryVersion | 0 | OldGetScreenInfo | 1 |
| SetScreenConfig | 2 | OldScreenChangeSelectInput | 3 |
| SelectInput | 4 | GetScreenInfo | 5 |
| GetScreenSizeRange | 6 | SetScreenSize | 7 |
| GetScreenResources | 8 | GetOutputInfo | 9 |
| ListOutputProperties | 10 | QueryOutputProperty | 11 |
| ConfigureOutputProperty | 12 | ChangeOutputProperty | 13 |
| DeleteOutputProperty | 14 | GetOutputProperty | 15 |
| CreateMode | 16 | DestroyMode | 17 |
| AddOutputMode | 18 | DeleteOutputMode | 19 |
| GetCrtcInfo | 20 | SetCrtcConfig | 21 |
| GetCrtcGammaSize | 22 | GetCrtcGamma | 23 |
| SetCrtcGamma | 24 | GetScreenResourcesCurrent | 25 |
| SetCrtcTransform | 26 | GetCrtcTransform | 27 |
| GetPanning | 28 | SetPanning | 29 |
| SetOutputPrimary | 30 | GetOutputPrimary | 31 |
| GetProviders | 32 | GetProviderInfo | 33 |
| SetProviderOffloadSink | 34 | SetProviderOutputSource | 35 |
| ListProviderProperties | 36 | QueryProviderProperty | 37 |
| ConfigureProviderProperty | 38 | ChangeProviderProperty | 39 |
| DeleteProviderProperty | 40 | GetProviderProperty | 41 |
| GetMonitors | 42 | SetMonitor | 43 |
| DeleteMonitor | 44 | CreateLease | 45 |
| FreeLease | 46 | | |

### Enums

| Object | Name | Value |
| --- | --- | --- |
| `RANDR_ERROR` | BadRROutput | 0 |
| `RANDR_ERROR` | BadRRCrtc | 1 |
| `RANDR_ERROR` | BadRRMode | 2 |
| `RANDR_ERROR` | BadRRProvider | 3 |
| `RANDR_ERROR` | BadRRLease | 4 |
| `RANDR_EVENT` | ScreenChangeNotify | 0 |
| `RANDR_EVENT` | Notify | 1 |
| `RANDR_NOTIFY_MASK` | ScreenChange | 1 |
| `RANDR_NOTIFY_MASK` | CrtcChange | 2 |
| `RANDR_NOTIFY_MASK` | OutputChange | 4 |
| `RANDR_NOTIFY_MASK` | OutputProperty | 8 |
| `RANDR_NOTIFY_MASK` | ProviderChange | 16 |
| `RANDR_NOTIFY_MASK` | ProviderProperty | 32 |
| `RANDR_NOTIFY_MASK` | ResourceChange | 64 |
| `RANDR_NOTIFY_MASK` | Lease | 128 |
| `RANDR_NOTIFY` | CrtcChange | 0 |
| `RANDR_NOTIFY` | OutputChange | 1 |
| `RANDR_NOTIFY` | OutputProperty | 2 |
| `RANDR_NOTIFY` | ProviderChange | 3 |
| `RANDR_NOTIFY` | ProviderProperty | 4 |
| `RANDR_NOTIFY` | ResourceChange | 5 |
| `RANDR_NOTIFY` | Lease | 6 |
| `RANDR_ROTATION` | Rotate0 | 1 |
| `RANDR_ROTATION` | Rotate90 | 2 |
| `RANDR_ROTATION` | Rotate180 | 4 |
| `RANDR_ROTATION` | Rotate270 | 8 |
| `RANDR_ROTATION` | ReflectX | 16 |
| `RANDR_ROTATION` | ReflectY | 32 |
| `RANDR_CONNECTION` | Connected | 0 |
| `RANDR_CONNECTION` | Disconnected | 1 |
| `RANDR_CONNECTION` | Unknown | 2 |
| `RANDR_SET_CONFIG` | Success | 0 |
| `RANDR_SET_CONFIG` | InvalidConfigTime | 1 |
| `RANDR_SET_CONFIG` | InvalidTime | 2 |
| `RANDR_SET_CONFIG` | Failed | 3 |
| `RANDR_TRANSFORM` | Unit | 1 |
| `RANDR_TRANSFORM` | ScaleUp | 2 |
| `RANDR_TRANSFORM` | ScaleDown | 4 |
| `RANDR_TRANSFORM` | Projective | 8 |
| `RANDR_CAPABILITY` | None | 0 |
| `RANDR_CAPABILITY` | SourceOutput | 1 |
| `RANDR_CAPABILITY` | SinkOutput | 2 |
| `RANDR_CAPABILITY` | SourceOffload | 4 |
| `RANDR_CAPABILITY` | SinkOffload | 8 |

## `src/protocol/render.js`

### `RENDER`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| QueryVersion | 0 | QueryPictFormats | 1 |
| QueryPictIndexValues | 2 | QueryDithers | 3 |
| CreatePicture | 4 | ChangePicture | 5 |
| SetPictureClipRectangles | 6 | FreePicture | 7 |
| Composite | 8 | Scale | 9 |
| Trapezoids | 10 | Triangles | 11 |
| TriStrip | 12 | TriFan | 13 |
| ColorTrapezoids | 14 | ColorTriangles | 15 |
| CreateGlyphSet | 17 | ReferenceGlyphSet | 18 |
| FreeGlyphSet | 19 | AddGlyphs | 20 |
| AddGlyphsFromPicture | 21 | FreeGlyphs | 22 |
| CompositeGlyphs8 | 23 | CompositeGlyphs16 | 24 |
| CompositeGlyphs32 | 25 | FillRectangles | 26 |
| CreateCursor | 27 | SetPictureTransform | 28 |
| QueryFilters | 29 | SetPictureFilter | 30 |
| CreateAnimCursor | 31 | AddTraps | 32 |
| CreateSolidFill | 33 | CreateLinearGradient | 34 |
| CreateRadialGradient | 35 | CreateConicalGradient | 36 |

### `RENDER_ERROR`, `RENDER_PICT_TYPE`

| Object | Name | Value |
| --- | --- | --- |
| `RENDER_ERROR` | BadPictFormat | 0 |
| `RENDER_ERROR` | BadPicture | 1 |
| `RENDER_ERROR` | BadPictOp | 2 |
| `RENDER_ERROR` | BadGlyphSet | 3 |
| `RENDER_ERROR` | BadGlyph | 4 |
| `RENDER_PICT_TYPE` | Indexed | 0 |
| `RENDER_PICT_TYPE` | Direct | 1 |

### `PICT_OP`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| Clear | 0 | Src | 1 |
| Dst | 2 | Over | 3 |
| OverReverse | 4 | In | 5 |
| InReverse | 6 | Out | 7 |
| OutReverse | 8 | Atop | 9 |
| AtopReverse | 10 | Xor | 11 |
| Add | 12 | Saturate | 13 |
| Multiply | 0x30 | Screen | 0x31 |
| Overlay | 0x32 | Darken | 0x33 |
| Lighten | 0x34 | ColorDodge | 0x35 |
| ColorBurn | 0x36 | HardLight | 0x37 |
| SoftLight | 0x38 | Difference | 0x39 |
| Exclusion | 0x3a | HSLHue | 0x3b |
| HSLSaturation | 0x3c | HSLColor | 0x3d |
| HSLLuminosity | 0x3e | | |

### `CP`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| Repeat | 1 | AlphaMap | 2 |
| AlphaXOrigin | 4 | AlphaYOrigin | 8 |
| ClipXOrigin | 16 | ClipYOrigin | 32 |
| ClipMask | 64 | GraphicsExposure | 128 |
| SubwindowMode | 256 | PolyEdge | 512 |
| PolyMode | 1024 | Dither | 2048 |
| ComponentAlpha | 4096 | | |

### Small enums and arrays

| Object | Name | Value |
| --- | --- | --- |
| `REPEAT` | None | 0 |
| `REPEAT` | Normal | 1 |
| `REPEAT` | Pad | 2 |
| `REPEAT` | Reflect | 3 |
| `POLY_EDGE` | Sharp | 0 |
| `POLY_EDGE` | Smooth | 1 |
| `POLY_MODE` | Precise | 0 |
| `POLY_MODE` | Imprecise | 1 |
| `SUBPIXEL` | Unknown | 0 |
| `SUBPIXEL` | HorizontalRGB | 1 |
| `SUBPIXEL` | HorizontalBGR | 2 |
| `SUBPIXEL` | VerticalRGB | 3 |
| `SUBPIXEL` | VerticalBGR | 4 |
| `SUBPIXEL` | None | 5 |

`FILTER` maps `Nearest`, `Bilinear`, `Convolution`, `Fast`, `Good`, `Best` to
the strings `'nearest'`, `'bilinear'`, `'convolution'`, `'fast'`, `'good'`,
`'best'`. `RENDER_FORMATS` is the string array `A1`, `A4`, `A8`, `RGB8`,
`RGB16`, `RGB24`, `RGB32`, `ARGB32`, `XRGB32`, `BGR8`, `BGR16`, `BGR24`,
`ABGR32`, `XBGR32`.

## `src/protocol/shape.js`

| Object | Name | Value |
| --- | --- | --- |
| `SHAPE` | QueryVersion | 0 |
| `SHAPE` | Rectangles | 1 |
| `SHAPE` | Mask | 2 |
| `SHAPE` | Combine | 3 |
| `SHAPE` | Offset | 4 |
| `SHAPE` | QueryExtents | 5 |
| `SHAPE` | SelectInput | 6 |
| `SHAPE` | InputSelected | 7 |
| `SHAPE` | GetRectangles | 8 |
| `SHAPE_OP` | Set | 0 |
| `SHAPE_OP` | Union | 1 |
| `SHAPE_OP` | Intersect | 2 |
| `SHAPE_OP` | Subtract | 3 |
| `SHAPE_OP` | Invert | 4 |
| `SHAPE_KIND` | Bounding | 0 |
| `SHAPE_KIND` | Clip | 1 |
| `SHAPE_KIND` | Input | 2 |
| `SHAPE_EVENT` | Notify | 0 |
| `SHAPE_NOTIFY_MASK` | Notify | 1 |

## `src/protocol/sync.js`

### `SYNC`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| Initialize | 0 | ListSystemCounters | 1 |
| CreateCounter | 2 | SetCounter | 3 |
| ChangeCounter | 4 | QueryCounter | 5 |
| DestroyCounter | 6 | Await | 7 |
| CreateAlarm | 8 | ChangeAlarm | 9 |
| QueryAlarm | 10 | DestroyAlarm | 11 |
| SetPriority | 12 | GetPriority | 13 |
| CreateFence | 14 | TriggerFence | 15 |
| ResetFence | 16 | DestroyFence | 17 |
| QueryFence | 18 | AwaitFence | 19 |

### Enums

| Object | Name | Value |
| --- | --- | --- |
| `SYNC_ERROR` | Counter | 0 |
| `SYNC_ERROR` | Alarm | 1 |
| `SYNC_ERROR` | Fence | 2 |
| `SYNC_EVENT` | CounterNotify | 0 |
| `SYNC_EVENT` | AlarmNotify | 1 |
| `SYNC_EVENT_MASK` | CounterNotify | 1 |
| `SYNC_EVENT_MASK` | AlarmNotify | 2 |
| `SYNC_VALUE_TYPE` | Absolute | 0 |
| `SYNC_VALUE_TYPE` | Relative | 1 |
| `SYNC_TEST_TYPE` | PositiveTransition | 0 |
| `SYNC_TEST_TYPE` | NegativeTransition | 1 |
| `SYNC_TEST_TYPE` | PositiveComparison | 2 |
| `SYNC_TEST_TYPE` | NegativeComparison | 3 |
| `SYNC_ALARM_STATE` | Active | 0 |
| `SYNC_ALARM_STATE` | Inactive | 1 |
| `SYNC_ALARM_STATE` | Destroyed | 2 |
| `SYNC_CHANGE_ALARM` | Counter | 1 |
| `SYNC_CHANGE_ALARM` | ValueType | 2 |
| `SYNC_CHANGE_ALARM` | Value | 4 |
| `SYNC_CHANGE_ALARM` | TestType | 8 |
| `SYNC_CHANGE_ALARM` | Delta | 16 |
| `SYNC_CHANGE_ALARM` | Events | 32 |
| `SYNC_AWAIT` | AlarmNotify | 1 |

## `src/protocol/xcmisc.js`

| Object | Name | Value |
| --- | --- | --- |
| `XCMISC` | GetVersion | 0 |
| `XCMISC` | GetXIDRange | 1 |
| `XCMISC` | GetXIDList | 2 |

`XCMISC_NAME` is `'XC-MISC'`; `XCMISC_VERSION` is `{ major: 1, minor: 1 }`.

## `src/protocol/xfixes.js`

### `XFIXES`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| QueryVersion | 0 | ChangeSaveSet | 1 |
| SelectSelectionInput | 2 | SelectCursorInput | 3 |
| GetCursorImage | 4 | CreateRegion | 5 |
| CreateRegionFromBitmap | 6 | CreateRegionFromWindow | 7 |
| CreateRegionFromGC | 8 | CreateRegionFromPicture | 9 |
| DestroyRegion | 10 | SetRegion | 11 |
| CopyRegion | 12 | UnionRegion | 13 |
| IntersectRegion | 14 | SubtractRegion | 15 |
| InvertRegion | 16 | TranslateRegion | 17 |
| RegionExtents | 18 | FetchRegion | 19 |
| SetGCClipRegion | 20 | SetWindowShapeRegion | 21 |
| SetPictureClipRegion | 22 | SetCursorName | 23 |
| GetCursorName | 24 | GetCursorImageAndName | 25 |
| ChangeCursor | 26 | ChangeCursorByName | 27 |
| ExpandRegion | 28 | HideCursor | 29 |
| ShowCursor | 30 | CreatePointerBarrier | 31 |
| DestroyPointerBarrier | 32 | SetClientDisconnectMode | 33 |
| GetClientDisconnectMode | 34 | | |

### Enums

| Object | Name | Value |
| --- | --- | --- |
| `XFIXES_ERROR` | BadRegion | 0 |
| `XFIXES_ERROR` | BadBarrier | 1 |
| `XFIXES_EVENT` | SelectionNotify | 0 |
| `XFIXES_EVENT` | CursorNotify | 1 |
| `XFIXES_SAVE_SET` | Insert | 0 |
| `XFIXES_SAVE_SET` | Delete | 1 |
| `XFIXES_SELECTION` | SetSelectionOwner | 0 |
| `XFIXES_SELECTION` | SelectionWindowDestroy | 1 |
| `XFIXES_SELECTION` | SelectionClientClose | 2 |
| `XFIXES_SELECTION_MASK` | SetSelectionOwner | 1 |
| `XFIXES_SELECTION_MASK` | SelectionWindowDestroy | 2 |
| `XFIXES_SELECTION_MASK` | SelectionClientClose | 4 |
| `XFIXES_CURSOR_NOTIFY` | DisplayCursor | 0 |
| `XFIXES_CURSOR_NOTIFY_MASK` | DisplayCursor | 1 |
| `XFIXES_BARRIER_DIRECTION` | PositiveX | 0 |
| `XFIXES_BARRIER_DIRECTION` | PositiveY | 1 |
| `XFIXES_BARRIER_DIRECTION` | NegativeX | 2 |
| `XFIXES_BARRIER_DIRECTION` | NegativeY | 3 |

## `src/protocol/xinerama.js`

| Object | Name | Value |
| --- | --- | --- |
| `XINERAMA` | QueryVersion | 0 |
| `XINERAMA` | GetState | 1 |
| `XINERAMA` | GetScreenCount | 2 |
| `XINERAMA` | GetScreenSize | 3 |
| `XINERAMA` | IsActive | 4 |
| `XINERAMA` | QueryScreens | 5 |

`XINERAMA_NAME` is `'Xinerama'`; `XINERAMA_VERSION` is
`{ major: 1, minor: 1 }`.

## `src/protocol/xinput.js`

### `XINPUT`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| GetExtensionVersion | 1 | ListInputDevices | 2 |
| OpenDevice | 3 | CloseDevice | 4 |
| SetDeviceMode | 5 | SelectExtensionEvent | 6 |
| GetSelectedExtensionEvents | 7 | ChangeDeviceDontPropagateList | 8 |
| GetDeviceDontPropagateList | 9 | GetDeviceMotionEvents | 10 |
| ChangeKeyboardDevice | 11 | ChangePointerDevice | 12 |
| GrabDevice | 13 | UngrabDevice | 14 |
| GrabDeviceKey | 15 | UngrabDeviceKey | 16 |
| GrabDeviceButton | 17 | UngrabDeviceButton | 18 |
| AllowDeviceEvents | 19 | GetDeviceFocus | 20 |
| SetDeviceFocus | 21 | GetFeedbackControl | 22 |
| ChangeFeedbackControl | 23 | GetDeviceKeyMapping | 24 |
| ChangeDeviceKeyMapping | 25 | GetDeviceModifierMapping | 26 |
| SetDeviceModifierMapping | 27 | GetDeviceButtonMapping | 28 |
| SetDeviceButtonMapping | 29 | QueryDeviceState | 30 |
| SendExtensionEvent | 31 | DeviceBell | 32 |
| SetDeviceValuators | 33 | GetDeviceControl | 34 |
| ChangeDeviceControl | 35 | ListDeviceProperties | 36 |
| ChangeDeviceProperty | 37 | DeleteDeviceProperty | 38 |
| GetDeviceProperty | 39 | XIQueryPointer | 40 |
| XIWarpPointer | 41 | XIChangeCursor | 42 |
| XIChangeHierarchy | 43 | XISetClientPointer | 44 |
| XIGetClientPointer | 45 | XISelectEvents | 46 |
| XIQueryVersion | 47 | XIQueryDevice | 48 |
| XISetFocus | 49 | XIGetFocus | 50 |
| XIGrabDevice | 51 | XIUngrabDevice | 52 |
| XIAllowEvents | 53 | XIPassiveGrabDevice | 54 |
| XIPassiveUngrabDevice | 55 | XIListProperties | 56 |
| XIChangeProperty | 57 | XIDeleteProperty | 58 |
| XIGetProperty | 59 | XIGetSelectedEvents | 60 |
| XIBarrierReleasePointer | 61 | | |

### `XINPUT_ERROR`

| Name | Value |
| --- | --- |
| BadDevice | 0 |
| BadEvent | 1 |
| BadMode | 2 |
| BadDeviceBusy | 3 |
| BadClass | 4 |

### `XINPUT_EVENT`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| DeviceChanged | 1 | KeyPress | 2 |
| KeyRelease | 3 | ButtonPress | 4 |
| ButtonRelease | 5 | Motion | 6 |
| Enter | 7 | Leave | 8 |
| FocusIn | 9 | FocusOut | 10 |
| HierarchyChanged | 11 | PropertyEvent | 12 |
| RawKeyPress | 13 | RawKeyRelease | 14 |
| RawButtonPress | 15 | RawButtonRelease | 16 |
| RawMotion | 17 | TouchBegin | 18 |
| TouchUpdate | 19 | TouchEnd | 20 |
| TouchOwnership | 21 | RawTouchBegin | 22 |
| RawTouchUpdate | 23 | RawTouchEnd | 24 |
| BarrierHit | 25 | BarrierLeave | 26 |
| GesturePinchBegin | 27 | GesturePinchUpdate | 28 |
| GesturePinchEnd | 29 | GestureSwipeBegin | 30 |
| GestureSwipeUpdate | 31 | GestureSwipeEnd | 32 |

### `XI2_EVENT_MASK`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| DeviceChanged | 2 | KeyPress | 4 |
| KeyRelease | 8 | ButtonPress | 16 |
| ButtonRelease | 32 | Motion | 64 |
| Enter | 128 | Leave | 256 |
| FocusIn | 512 | FocusOut | 1024 |
| HierarchyChanged | 2048 | PropertyEvent | 4096 |
| RawKeyPress | 8192 | RawKeyRelease | 16384 |
| RawButtonPress | 32768 | RawButtonRelease | 65536 |
| RawMotion | 131072 | TouchBegin | 262144 |
| TouchUpdate | 524288 | TouchEnd | 1048576 |
| TouchOwnership | 2097152 | RawTouchBegin | 4194304 |
| RawTouchUpdate | 8388608 | RawTouchEnd | 16777216 |
| BarrierHit | 33554432 | BarrierLeave | 67108864 |

### Other XInput enums

| Object | Name | Value |
| --- | --- | --- |
| `XINPUT_DEVICE` | MasterPointer | 1 |
| `XINPUT_DEVICE` | MasterKeyboard | 2 |
| `XINPUT_DEVICE` | SlavePointer | 3 |
| `XINPUT_DEVICE` | SlaveKeyboard | 4 |
| `XINPUT_DEVICE` | FloatingSlave | 5 |
| `XINPUT_DEVICE_ID` | AllDevices | 0 |
| `XINPUT_DEVICE_ID` | AllMasterDevices | 1 |
| `XINPUT_CLASS` | Key | 0 |
| `XINPUT_CLASS` | Button | 1 |
| `XINPUT_CLASS` | Valuator | 2 |
| `XINPUT_CLASS` | Scroll | 3 |
| `XINPUT_CLASS` | Touch | 8 |
| `XINPUT_CLASS` | Gesture | 9 |
| `XINPUT_MODE` | Relative | 0 |
| `XINPUT_MODE` | Absolute | 1 |
| `XINPUT_GRAB_MODE` | Sync | 0 |
| `XINPUT_GRAB_MODE` | Async | 1 |
| `XINPUT_GRAB_MODE` | Touch | 2 |
| `XINPUT_GRAB_STATUS` | Success | 0 |
| `XINPUT_GRAB_STATUS` | AlreadyGrabbed | 1 |
| `XINPUT_GRAB_STATUS` | InvalidTime | 2 |
| `XINPUT_GRAB_STATUS` | NotViewable | 3 |
| `XINPUT_GRAB_STATUS` | Frozen | 4 |
| `XINPUT_ALLOW` | AsyncDevice | 0 |
| `XINPUT_ALLOW` | SyncDevice | 1 |
| `XINPUT_ALLOW` | ReplayDevice | 2 |
| `XINPUT_ALLOW` | AsyncPairedDevice | 3 |
| `XINPUT_ALLOW` | AsyncPair | 4 |
| `XINPUT_ALLOW` | SyncPair | 5 |
| `XINPUT_ALLOW` | AcceptTouch | 6 |
| `XINPUT_ALLOW` | RejectTouch | 7 |
| `XINPUT_PROPERTY_MODE` | Replace | 0 |
| `XINPUT_PROPERTY_MODE` | Prepend | 1 |
| `XINPUT_PROPERTY_MODE` | Append | 2 |
| `XINPUT_PROPERTY_FLAG` | Deleted | 0 |
| `XINPUT_PROPERTY_FLAG` | Created | 1 |
| `XINPUT_PROPERTY_FLAG` | Modified | 2 |
| `XINPUT_SCROLL_TYPE` | Vertical | 1 |
| `XINPUT_SCROLL_TYPE` | Horizontal | 2 |
| `XINPUT_SCROLL_FLAG` | NoEmulation | 1 |
| `XINPUT_SCROLL_FLAG` | Preferred | 2 |
| `XINPUT_TOUCH_MODE` | DirectTouch | 1 |
| `XINPUT_TOUCH_MODE` | DependentTouch | 2 |
| `XINPUT_HIERARCHY` | AddMaster | 1 |
| `XINPUT_HIERARCHY` | AttachToMaster | 1 |
| `XINPUT_HIERARCHY` | RemoveMaster | 2 |
| `XINPUT_HIERARCHY` | Floating | 2 |
| `XINPUT_HIERARCHY` | AttachSlave | 3 |
| `XINPUT_HIERARCHY` | DetachSlave | 4 |
| `XINPUT_ANY_MODIFIER` | (scalar export) | 0x80000000 |

The duplicate values in `XINPUT_HIERARCHY` are in the source: `AddMaster` and
`AttachToMaster` are both 1, `RemoveMaster` and `Floating` are both 2.

## `src/protocol/xkb.js`

### `XKB`

| Name | Value | Name | Value |
| --- | --- | --- | --- |
| UseExtension | 0 | SelectEvents | 1 |
| Bell | 3 | GetState | 4 |
| LatchLockState | 5 | GetControls | 6 |
| SetControls | 7 | GetMap | 8 |
| SetMap | 9 | GetCompatMap | 10 |
| SetCompatMap | 11 | GetIndicatorState | 12 |
| GetIndicatorMap | 13 | SetIndicatorMap | 14 |
| GetNamedIndicator | 15 | SetNamedIndicator | 16 |
| GetNames | 17 | SetNames | 18 |
| GetGeometry | 19 | SetGeometry | 20 |
| PerClientFlags | 21 | ListComponents | 22 |
| GetKbdByName | 23 | GetDeviceInfo | 24 |
| SetDeviceInfo | 25 | SetDebuggingFlags | 101 |

### Enums and masks

| Object | Name | Value |
| --- | --- | --- |
| `XKB_ERROR` | BadKeyboard | 0 |
| `XKB_EVENT` | NewKeyboardNotify | 0 |
| `XKB_EVENT` | MapNotify | 1 |
| `XKB_EVENT` | StateNotify | 2 |
| `XKB_EVENT` | ControlsNotify | 3 |
| `XKB_EVENT` | IndicatorStateNotify | 4 |
| `XKB_EVENT` | IndicatorMapNotify | 5 |
| `XKB_EVENT` | NamesNotify | 6 |
| `XKB_EVENT` | CompatMapNotify | 7 |
| `XKB_EVENT` | BellNotify | 8 |
| `XKB_EVENT` | ActionMessage | 9 |
| `XKB_EVENT` | AccessXNotify | 10 |
| `XKB_EVENT` | ExtensionDeviceNotify | 11 |
| `XKB_EVENT_MASK` | NewKeyboardNotify | 1 |
| `XKB_EVENT_MASK` | MapNotify | 2 |
| `XKB_EVENT_MASK` | StateNotify | 4 |
| `XKB_EVENT_MASK` | ControlsNotify | 8 |
| `XKB_EVENT_MASK` | IndicatorStateNotify | 16 |
| `XKB_EVENT_MASK` | IndicatorMapNotify | 32 |
| `XKB_EVENT_MASK` | NamesNotify | 64 |
| `XKB_EVENT_MASK` | CompatMapNotify | 128 |
| `XKB_EVENT_MASK` | BellNotify | 256 |
| `XKB_EVENT_MASK` | ActionMessage | 512 |
| `XKB_EVENT_MASK` | AccessXNotify | 1024 |
| `XKB_EVENT_MASK` | ExtensionDeviceNotify | 2048 |
| `XKB_STATE` | ModifierState | 1 |
| `XKB_STATE` | ModifierBase | 2 |
| `XKB_STATE` | ModifierLatch | 4 |
| `XKB_STATE` | ModifierLock | 8 |
| `XKB_STATE` | GroupState | 16 |
| `XKB_STATE` | GroupBase | 32 |
| `XKB_STATE` | GroupLatch | 64 |
| `XKB_STATE` | GroupLock | 128 |
| `XKB_STATE` | CompatState | 256 |
| `XKB_STATE` | GrabMods | 512 |
| `XKB_STATE` | CompatGrabMods | 1024 |
| `XKB_STATE` | LookupMods | 2048 |
| `XKB_STATE` | CompatLookupMods | 4096 |
| `XKB_STATE` | PointerButton | 8192 |
| `XKB_MAP_COMPONENT` | KeyTypes | 1 |
| `XKB_MAP_COMPONENT` | KeySyms | 2 |
| `XKB_MAP_COMPONENT` | ModifierMap | 4 |
| `XKB_MAP_COMPONENT` | ExplicitComponents | 8 |
| `XKB_MAP_COMPONENT` | KeyActions | 16 |
| `XKB_MAP_COMPONENT` | KeyBehaviors | 32 |
| `XKB_MAP_COMPONENT` | VirtualMods | 64 |
| `XKB_MAP_COMPONENT` | VirtualModMap | 128 |
| `XKB_COMPONENT` | ClientMap | 1 |
| `XKB_COMPONENT` | ServerMap | 2 |
| `XKB_COMPONENT` | CompatMap | 4 |
| `XKB_COMPONENT` | IndicatorMap | 8 |
| `XKB_COMPONENT` | Names | 16 |
| `XKB_COMPONENT` | Geometry | 32 |
| `XKB_COMPONENT` | Controls | 64 |

Scalar exports: `XKB_USE_CORE_KBD` `0x0100` (256), `XKB_USE_CORE_PTR`
`0x0200` (512), `XKB_ALL_COMPONENTS` `0x7f` (127), `XKB_ALL_STATE_COMPONENTS`
`0x3fff` (16383).

## `src/protocol/xres.js`

| Object | Name | Value |
| --- | --- | --- |
| `XRES` | QueryVersion | 0 |
| `XRES` | QueryClients | 1 |
| `XRES` | QueryClientResources | 2 |
| `XRES` | QueryClientPixmapBytes | 3 |
| `XRES` | QueryClientIds | 4 |
| `XRES` | QueryResourceBytes | 5 |
| `XRES_CLIENT_ID_MASK` | LocalClientPid | 0x01 |
| `XRES_CLIENT_ID_MASK` | LocalClientPid2 | 0x02 |

`XRES_NAME` is `'X-Resource'`; `XRES_VERSION` is `{ major: 1, minor: 2 }`.

## `src/protocol/xtest.js`

| Object | Name | Value |
| --- | --- | --- |
| `XTEST` | GetVersion | 0 |
| `XTEST` | CompareCursor | 1 |
| `XTEST` | FakeInput | 2 |
| `XTEST` | GrabControl | 3 |
| `XTEST_FAKE_INPUT` | KeyPress | 2 |
| `XTEST_FAKE_INPUT` | KeyRelease | 3 |
| `XTEST_FAKE_INPUT` | ButtonPress | 4 |
| `XTEST_FAKE_INPUT` | ButtonRelease | 5 |
| `XTEST_FAKE_INPUT` | MotionNotify | 6 |

`XTEST_CURRENT_CURSOR` is `1`. `XTEST_NAME` is `'XTEST'`;
`XTEST_VERSION` is `{ major: 2, minor: 2 }`.

## Non-constant protocol modules

| File | Exports | Kind |
| --- | --- | --- |
| `atoms.js` | `create_atoms` | factory; predefined atom IDs are assigned from 1 in the order of the internal `PREDEFINED` then `EXTRA` arrays |
| `errors.js` | `x_error`, `bad_request`, `bad_value`, `bad_window`, `bad_pixmap`, `bad_atom`, `bad_cursor`, `bad_font`, `bad_drawable`, `bad_gc`, `bad_colormap`, `bad_match`, `bad_alloc`, `bad_length`, `bad_id_choice`, `extension_error` | error-packet builders |
| `events.js` | `key_event`, `button_event`, `motion_event`, `enter_leave_event`, `focus_event`, `keymap_event`, `expose_event`, `graphics_expose_event`, `no_expose_event`, `visibility_event`, `create_notify_event`, `destroy_notify_event`, `unmap_notify_event`, `map_notify_event`, `map_request_event`, `reparent_notify_event`, `configure_notify_event`, `configure_request_event`, `gravity_notify_event`, `resize_request_event`, `circulate_notify_event`, `circulate_request_event`, `property_notify_event`, `selection_clear_event`, `selection_request_event`, `selection_notify_event`, `colormap_notify_event`, `client_message_event`, `mapping_notify_event`, `generic_event` | event builders |
| `reader.js` | `reader` | bounds-checked byte cursor |
| `replies.js` | `reply`, `empty_reply`, `reply_with` | reply builders |
| `schema.js` | `SCHEMA`, `SCHEMA_BY_NAME`, `FIELD_TYPES` | declarative request data |
| `setup.js` | `parse_setup`, `setup_failure`, `setup_success` | handshake builder/parser |
| `writer.js` | `writer`, `request_header`, `finish_request`, `reply_header`, `finish_reply`, `event_header`, `finish_event` | packet builder |
| `xauth.js` | `parse_xauth`, `find_cookie`, `cookie_matches` | Xauthority parser and cookie check |
