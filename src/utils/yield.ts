let channel: MessageChannel | undefined
const waiters: Array<() => void> = []

export function yieldToEventLoop(): Promise<void> {
    // Let incoming messages (including abort) run between I/O chunks.
    // scheduler.yield() prioritizes its continuation over those messages.
    if (!channel) {
        // Reuse the channel until the worker is terminated.
        channel = new MessageChannel()
        channel.port1.onmessage = () => {
            waiters.shift()?.()
        }
    }

    return new Promise<void>(resolve => {
        waiters.push(resolve)
        channel!.port2.postMessage(null)
    })
}
