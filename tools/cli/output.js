export const out_of = (options) => options.out ?? ((line) => console.log(line))
export const err_of = (options) => options.err ?? ((line) => console.error(line))
