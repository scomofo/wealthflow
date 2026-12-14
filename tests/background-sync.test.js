const { BackgroundSyncCoordinator } = require('../src/main/background-sync');
describe('background sync coordinator',()=>{
  beforeEach(()=>jest.useFakeTimers());
  afterEach(()=>jest.useRealTimers());
  test('runs at startup and debounces repeated saves',async()=>{
    const syncOnce=jest.fn().mockResolvedValue({state:'same'});
    const c=new BackgroundSyncCoordinator({syncOnce,debounceMs:100});
    await c.start(); expect(syncOnce).toHaveBeenCalledTimes(1);
    c.markDirty(); c.markDirty(); jest.advanceTimersByTime(100); await Promise.resolve(); await Promise.resolve();
    expect(syncOnce).toHaveBeenCalledTimes(2);
  });
  test('blocks automatic work when remote review is required',async()=>{
    const syncOnce=jest.fn().mockResolvedValueOnce({state:'remote-newer'}).mockResolvedValue({state:'same'});
    const c=new BackgroundSyncCoordinator({syncOnce,debounceMs:10});
    await c.start(); c.markDirty(); jest.advanceTimersByTime(20); await Promise.resolve();
    expect(syncOnce).toHaveBeenCalledTimes(1);
    c.unblockAfterReview(); c.markDirty(); jest.advanceTimersByTime(10); await Promise.resolve(); await Promise.resolve();
    expect(syncOnce).toHaveBeenCalledTimes(2);
  });
  test.each(['running', 'shutdown'])('drains a committed edit during an upload (%s)', async (mode) => {
    let revision = 1;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const uploaded = [];
    const coordinator = new BackgroundSyncCoordinator({
      debounceMs: 5,
      syncOnce: async () => {
        uploaded.push(revision);
        await gate;
        return { state: 'same' };
      },
    });
    const first = coordinator.start();
    revision = 2;
    coordinator.markDirty();
    jest.advanceTimersByTime(5);
    const stopped = mode === 'shutdown' ? coordinator.stop() : Promise.resolve();
    release();
    await Promise.all([first, stopped]);
    expect(uploaded).toEqual([1, 2]);
  });

  test('a save during the final drain is included before stop resolves', async () => {
    let revision = 1;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const captured = [];
    const c = new BackgroundSyncCoordinator({ syncOnce: async () => {
      captured.push(revision);
      await gate;
      return { state: 'same' };
    } });
    const stopping = c.stop();
    revision = 2;
    c.markDirty();
    release();
    await stopping;
    expect(captured).toEqual([1, 2]);
  });

  test('coalesces concurrent runs',async()=>{
    let resolve; const pending=new Promise(r=>{resolve=r});
    const syncOnce=jest.fn(()=>pending);
    const c=new BackgroundSyncCoordinator({syncOnce});
    const a=c.run('a'), b=c.run('b'); resolve({state:'same'}); await Promise.all([a,b]);
    expect(syncOnce).toHaveBeenCalledTimes(1);
  });
});
