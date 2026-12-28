import { validate_object_path } from '../../dbus/validate.js'
import { bluez_error } from './names.js'
export const invalid_path = (path, what = 'path') =>
  validate_object_path(path) instanceof Error ? bluez_error('InvalidArguments', `invalid ${what} ${path}`) : null
