const the_error = (error) => error
const noop = () => {}

const FEATURES = [
  {
    id: 'demo',
    kicker: 'boot · greeter · desktop',
    title: 'From power-on to a terminal',
    copy: 'A live capture on an 8-core VM: the boot splash, the graphical login with its session chooser, the i3 desktop with the shader-drawn bar, then a terminal launches and runs neofetch. Yes, it is a video because we know what you think of screenshots and benchmarks.',
    proof: ['boot splash → greeter → desktop', 'session chooser on the login screen', '8-core VM · live 800×600 capture'],
  },
  {
    id: 'desktop',
    kicker: 'x11 / drm / vulkan',
    title: 'A whole desktop in one binary',
    copy: 'i3, the shader-drawn bar, notifications, a file manager and a terminal on a real X11 session. No Xorg. No compositor in the middle. No "just install thirty packages first". The whole desktop comes out of one executable and the hardest part was resisting the urge to write a manifesto.',
    proof: ['X11 core + 19 extensions', 'Vulkan present, DRM/KMS scanout', 'i3, bar, launcher and terminal'],
  },
  {
    id: 'dbus',
    kicker: 'builtin d-bus',
    title: 'The session bus is a worker',
    copy: 'dominux serves the session bus itself: names, matches, activation, fd passing, monitoring, a ServiceManager and the desktop portal on top. libnotify, gdbus, busctl and dbus-send connect to it unchanged — the notification on the right arrived through it. No dbus-daemon, no dbus-broker, no "have you tried restarting the bus?"',
    proof: ['no dbus-daemon or dbus-broker', 'built-in portal + org.freedesktop.Notifications + SNI', 'ServiceManager ListUnits over the bus'],
  },
  {
    id: 'audio',
    kicker: 'builtin sound server',
    title: 'PulseAudio and PipeWire, inside',
    copy: 'A built-in sound server speaks the PulseAudio protocol and a native PipeWire subset, with ALSA devices, profile and port switching, per-stream volume and a tray mixer. Bluetooth A2DP and HFP plug into the same graph. No PipeWire daemon, no PulseAudio daemon, no forty-line asoundrc sacrificing a chicken for a beep.',
    proof: ['pulse ready · 7 sinks · 9 sources', 'ALSA devices, profiles, ports, resampling', 'tray mixer over the control socket'],
  },
  {
    id: 'bluetooth',
    kicker: 'builtin bluetooth',
    title: 'Kernel mgmt, not BlueZ',
    copy: 'Bluetooth runs directly on the kernel management and HCI sockets: adapters, discovery, pairing, bonds, classic HID, HOGP/GATT, SDP, AVDTP/SBC and AVRCP. Face the BlueZ D-Bus API and the tools and applets already know how to talk to it. BlueZ does not even get its own daemon to blame.',
    proof: ['hci0 adapter power and discovery', 'connected HID keyboard in the tray', 'HID, HOGP, A2DP, AVRCP, PAN'],
  },
  {
    id: 'tray',
    kicker: 'sni + xembed',
    title: 'A tray that speaks both dialects',
    copy: 'StatusNotifierItems over D-Bus with dbusmenu, plus the classic XEmbed dock for older apps. Icons, tooltips, notifications and a real menu host live in the bar — no panel plugin, no shell extension, no compositor needed to draw a popup. Menus open on the first click. Revolutionary, apparently.',
    proof: ['SNI item + dbusmenu context menu', 'XEmbed icon dock', 'notification centre in the same bar'],
  },
  {
    id: 'wayland',
    kicker: 'waylandX host',
    title: 'Wayland apps, X11 rules',
    copy: 'Legacy Wayland clients run through the in-server waylandX host, side by side with X11 windows in the same window manager. XDG toplevels, popups, dmabuf, text-input and IME, drag and drop, primary selection, fractional scale and presentation feedback are in-tree. Wayland apps get a guest room, not the deed to the house.',
    proof: ['GTK3 Wayland client next to an X11 terminal', 'one bar, one window manager, one screen', 'dmabuf + syncobj + XDG toplevels'],
  },
  {
    id: 'multiseat',
    kicker: 'multiseat / multicursor',
    title: 'One server, many seats',
    copy: 'Per-seat X servers, KMS leases through seatd, logind device handoff, VT modes and per-user sessions with separate cookies. Multiple masters and a cursor per seat; isolated Xauthority keeps users out of each other\'s way. Two seats sharing one GPU without noticing each other: try that on a "simple" compositor.',
    proof: ['per-seat plan with cards, VT and session', 'KMS leases + seatd broker', 'logind device handoff and own auth'],
  },
  {
    id: 'mesh',
    kicker: 'mesh',
    title: 'Move a window to another machine',
    copy: 'The mesh agent shares a window with a peer and presents it in a local proxy view, with input, clipboard relay and a retargetable view that can hop between peers. Loopback by default, host bind opt-in, MIT-MAGIC-COOKIE auth; WireGuard or Tailscale carries the network. No browser tab, no proprietary relay, no meeting.',
    proof: ['listener bound on 127.0.0.1:7444', 'shares, views, peers and retarget', '0600 config, cookie auth, no extra daemon'],
  },
  {
    id: 'launcher',
    kicker: 'launcher',
    title: 'Search apps, commands and hosts',
    copy: 'The bundled launcher ranks applications, PATH commands and SSH hosts in one keyboard-first flow, with a theme that matches the rest of the desktop. Start typing and it narrows to what you actually meant. No Electron, no webview, no four-hundred-millisecond spinner; your hands are already on the keyboard.',
    proof: ['desktop entries + PATH + ssh hosts', 'ranked, theme-matched prompt', 'keyboard-first over the live desktop'],
  },
]

const pad = (value) => String(value).padStart(2, '0')

const text_of = (element, value) => {
  if (element !== null) element.textContent = value
}

const prefers_reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

const pause_video = (video) => {
  video.pause()
  video.autoplay = false
  if (video.readyState > 0 && video.currentTime !== 0) video.currentTime = 0
}

const play_video = (video, reduced) => {
  if (reduced) return pause_video(video)
  video.autoplay = true
  const started = video.play()
  if (started !== undefined) started.catch(noop)
}

const show_video = (slide, active, reduced) => {
  const video = slide.querySelector('video')
  if (video === null) return
  if (active) return play_video(video, reduced)
  pause_video(video)
}

const init_tour = (root) => {
  const slides = [...root.querySelectorAll('[data-tour-slide]')]
  const tabs = [...root.querySelectorAll('[data-tour-tab]')]
  if (slides.length === 0 || tabs.length === 0) return
  const reduced = prefers_reduced()
  const kicker = root.querySelector('[data-tour-kicker]')
  const title = root.querySelector('[data-tour-title]')
  const copy = root.querySelector('[data-tour-copy]')
  const proof = root.querySelector('[data-tour-proof]')
  const counter = root.querySelector('[data-tour-counter]')
  const prev = root.querySelector('[data-tour-prev]')
  const next = root.querySelector('[data-tour-next]')
  let index = 0

  const render_proof = (items) => {
    if (proof === null) return
    const rows = (Array.isArray(items) ? items : []).map((text) => {
      const item = document.createElement('li')
      item.textContent = text
      return item
    })
    proof.replaceChildren(...rows)
  }

  const show = (next_index, focus) => {
    const total = slides.length
    index = ((next_index % total) + total) % total
    slides.forEach((slide, at) => {
      const active = at === index
      slide.classList.toggle('is-active', active)
      slide.setAttribute('aria-hidden', active ? 'false' : 'true')
      show_video(slide, active, reduced)
    })
    tabs.forEach((tab, at) => {
      const active = at === index
      tab.classList.toggle('is-active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
      tab.setAttribute('tabindex', active ? '0' : '-1')
    })
    const feature = FEATURES[index]
    if (feature !== undefined) {
      text_of(kicker, feature.kicker)
      text_of(title, feature.title)
      text_of(copy, feature.copy)
      render_proof(feature.proof)
    }
    text_of(counter, `${pad(index + 1)} / ${pad(total)}`)
    if (focus === true && tabs[index] !== undefined) tabs[index].focus()
  }

  tabs.forEach((tab, at) => {
    tab.addEventListener('click', () => show(at))
    tab.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      if (event.key === 'Home') return show(0, true)
      if (event.key === 'End') return show(tabs.length - 1, true)
      if (step === 0) return
      event.preventDefault()
      show(index + step, true)
    })
  })
  if (prev !== null) prev.addEventListener('click', () => show(index - 1))
  if (next !== null) next.addEventListener('click', () => show(index + 1))
  root.addEventListener('keydown', (event) => {
    if (event.target.closest('[data-tour-tab]')) return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      show(index + 1)
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      show(index - 1)
    }
  })
  let start_x = null
  root.addEventListener('pointerdown', (event) => { start_x = event.clientX })
  root.addEventListener('pointerup', (event) => {
    if (start_x === null) return
    const delta = event.clientX - start_x
    start_x = null
    if (Math.abs(delta) < 48) return
    show(index + (delta < 0 ? 1 : -1))
  })
  show(0)
}

Promise.resolve().then(() => {
  const root = document.querySelector('[data-tour]')
  if (root !== null) init_tour(root)
}).catch(the_error)
