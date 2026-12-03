type SchedulerLike = {
    yield?: () => Promise<void>
}

export async function yieldToEventLoop(): Promise<void> {
    const scheduler = (globalThis as { scheduler?: SchedulerLike }).scheduler

    if (scheduler?.yield) {
        await scheduler.yield()
        return
    }

    await new Promise<void>(resolve => {
        setTimeout(resolve, 0)
    })
}
