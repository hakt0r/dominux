// popup-focus — the native popup owns focus for menus but must also enforce a
// real modal keyboard/pointer grab for the launcher, release it on hide/close,
// hide the click catcher with the window, and never let a focus-loss race close
// a modal launcher.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'

const source_of = (relative) => readFile(new URL(relative, import.meta.url).pathname, { encoding: 'utf8' })
const focus_source = await source_of('../native/popup/popup_focus.c')
const input_source = await source_of('../native/popup/popup_input.c')
const window_source = await source_of('../native/popup/popup_window.c')
const popup_source = await source_of('../native/popup/popup.c')

const body_of = (source, name) => {
  const definition = new RegExp(`^[A-Za-z_][A-Za-z0-9_ *]*\\b${name}\\s*\\(`, 'm').exec(source)
  assert.ok(definition !== null, `${name} exists`)
  const open = source.indexOf('{', definition.index)
  let depth = 0
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === '{') depth += 1
    if (source[at] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open, at + 1)
    }
  }
  return ''
}

test('a modal grab takes both the keyboard and the pointer on the popup window', () => {
  const grab = body_of(focus_source, 'dx_grab_seat')
  assert.ok(grab.includes('XGrabKeyboard('))
  assert.ok(grab.includes('XGrabPointer('))
  assert.ok(grab.includes('GrabModeAsync'))
  assert.ok(grab.includes('dx_modal'))
  assert.ok(grab.includes('dx_window_visible()'))
  const ungrab = body_of(focus_source, 'dx_ungrab_seat')
  assert.ok(ungrab.includes('XUngrabKeyboard('))
  assert.ok(ungrab.includes('XUngrabPointer('))
})

test('the grab job records the modal request and open resets it for menus', () => {
  const apply = body_of(window_source, 'dx_apply_job')
  const grab_case = apply.slice(apply.indexOf('case DX_JOB_GRAB'), apply.indexOf('case DX_JOB_SHOW'))
  assert.ok(grab_case.includes('dx_modal = job->x != 0'))
  assert.ok(grab_case.includes('dx_grab_seat()'))
  assert.ok(grab_case.includes('dx_ungrab_seat()'))
  const show = body_of(window_source, 'dx_show_window')
  assert.ok(show.indexOf('dx_modal = 0') >= 0, 'a new open starts non-modal')
})

test('a modal grab installs an invisible cursor and restores it on ungrab', () => {
  const grab = body_of(focus_source, 'dx_grab_seat')
  assert.ok(grab.includes('dx_blank_cursor_for('))
  assert.ok(grab.includes('cursor'), 'the pointer grab carries the blank cursor')
  assert.ok(!grab.includes('None, None, CurrentTime'), 'the pointer grab no longer leaves the cursor untouched')
  const make = body_of(focus_source, 'dx_make_blank_cursor')
  assert.ok(make.includes('XCreatePixmap('))
  assert.ok(make.includes('XFillRectangle('))
  assert.ok(make.includes('XCreatePixmapCursor('))
  const ungrab = body_of(focus_source, 'dx_ungrab_seat')
  assert.ok(ungrab.includes('XUngrabPointer('))
  assert.ok(ungrab.includes('dx_release_blank_cursor('))
  assert.ok(ungrab.indexOf('XUngrabPointer(') < ungrab.indexOf('dx_release_blank_cursor('))
  const release = body_of(focus_source, 'dx_release_blank_cursor')
  assert.ok(release.includes('XFreeCursor('))
})

test('a failed modal grab rolls back the seat instead of staying half-modal', () => {
  const grab = body_of(focus_source, 'dx_grab_seat')
  const keyboard_fail = grab.slice(grab.indexOf('XGrabKeyboard('), grab.indexOf('dx_keyboard_grabbed = 1'))
  assert.ok(keyboard_fail.includes('dx_ungrab_seat()'))
  assert.ok(keyboard_fail.includes('dx_modal_grab_failed()'))
  const pointer_fail = grab.slice(grab.indexOf('XGrabPointer('), grab.indexOf('dx_pointer_grabbed = 1'))
  assert.ok(pointer_fail.includes('dx_ungrab_seat()'))
  assert.ok(pointer_fail.includes('dx_modal_grab_failed()'))
  const failed = body_of(focus_source, 'dx_modal_grab_failed')
  assert.ok(failed.includes('dismiss'), 'the launcher tells the page to close')
  assert.ok(failed.includes('dx_hide_window()'), 'a failed modal grab never leaves the popup visible')
})

test('opening a new popup releases the previous modal grab before resetting modal state', () => {
  const show = body_of(window_source, 'dx_show_window')
  const reset = show.indexOf('dx_modal = 0')
  const release = show.indexOf('dx_ungrab_seat()')
  assert.ok(release >= 0 && release < reset, 'the previous modal grab is released first')
  assert.ok(show.includes('dx_keyboard_grabbed'))
  assert.ok(show.includes('dx_pointer_grabbed'))
})

test('focus loss cannot hide a modal launcher', () => {
  const schedule = body_of(focus_source, 'dx_schedule_focus_check')
  assert.ok(schedule.includes('if (dx_modal) return'))
  const check = body_of(focus_source, 'dx_focus_check_cb')
  const guard = check.indexOf('if (dx_modal)')
  assert.ok(guard >= 0)
  assert.ok(guard < check.indexOf('dx_hide_window()'), 'the modal guard precedes hiding')
  assert.ok(check.includes('dismiss'), 'a non-modal focus loss tells the page it closed')
})

test('hiding the popup unmaps the catcher and releases the modal grab', () => {
  const hide = body_of(window_source, 'dx_hide_window')
  assert.ok(hide.includes('dx_catcher_hide()'), 'the full-screen catcher never lingers after hide')
  assert.ok(hide.includes('dx_modal = 0'))
  assert.ok(hide.indexOf('dx_ungrab_seat()') >= 0)
})

test('a pointer press outside the popup dismisses even under an active grab', () => {
  const outside = body_of(input_source, 'dx_point_outside_popup')
  assert.ok(outside.includes('x_root'))
  assert.ok(outside.includes('y_root'))
  assert.ok(outside.includes('attributes.width'))
  const press = body_of(input_source, 'dx_wheel_press')
  assert.ok(press.includes('dx_point_outside_popup(button)'))
  assert.ok(press.includes('dismiss'))
})

test('close always queues the hide cleanup once the popup thread has started', () => {
  const close = body_of(popup_source, 'dx_popup_close')
  assert.ok(close.includes('dx_started'))
  assert.ok(close.includes('dx_push_job(DX_JOB_CLOSE'))
  assert.ok(!close.includes('if (!open) return 0'))
})
