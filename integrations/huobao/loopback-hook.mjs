// 最薄的监听绑定：官方 @hono/node-server 未暴露 host 参数时，强制其 HTTP 监听回环地址。
// 不修改官方源码，也不复制原版 UI。
import net from 'node:net'

const original = net.Server.prototype.listen
net.Server.prototype.listen = function (...args) {
  if (typeof args[0] === 'number') {
    if (typeof args[1] === 'string') return original.apply(this, args)
    return original.call(this, args[0], '127.0.0.1', ...args.slice(1))
  }
  if (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
    const options = { ...args[0] }
    if (!options.host && !options.path) options.host = '127.0.0.1'
    return original.call(this, options, ...args.slice(1))
  }
  return original.apply(this, args)
}
