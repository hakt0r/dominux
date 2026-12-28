export const print_of = (options) => options.print ?? console.log
export const warn_of = (options) => options.warn ?? console.warn
export const error_of = (options) => options.error ?? console.error
export const show = (options, text) => print_of(options)(options.dryRun === true ? `would: ${text}` : text)
