//! Reboots, the USB bootloader, and the watchdog: everything needed to update
//! and recover the device without a debug probe.
//!
//! - [`request_reboot`] asks the supervisor to restart into the firmware or into
//!   the RP2040's ROM USB bootloader (the `RPI-RP2` drive that accepts `.uf2`
//!   files). The bootloader lives in mask ROM, so no firmware bug can remove it.
//! - [`supervisor`] owns the hardware watchdog. It feeds it only while the
//!   router keeps proving it is alive ([`router_alive`]), so a router that
//!   deadlocks, or an executor that stops running (busy loop, panic, fault),
//!   restarts the device by itself.
//! - [`boot_cause`] reports, once per boot, whether the last reset came from
//!   the watchdog and why.

use core::sync::atomic::{AtomicU32, Ordering};

use defmt::{info, warn};
use embassy_futures::select::{select, Either};
use embassy_rp::watchdog::{ResetReason, Watchdog};
use embassy_sync::blocking_mutex::raw::CriticalSectionRawMutex;
use embassy_sync::signal::Signal;
use embassy_time::{Duration, Instant, Ticker};

/// Where a requested reboot should land.
#[derive(Clone, Copy, PartialEq, Eq, Debug, defmt::Format)]
pub enum RebootTarget {
    /// Restart the firmware.
    Firmware,
    /// Restart into the ROM USB bootloader (mass storage + PICOBOOT).
    Bootloader,
}

static REBOOT: Signal<CriticalSectionRawMutex, RebootTarget> = Signal::new();

/// Ask the [`supervisor`] to reboot. Returns at once; the reboot happens on
/// the supervisor's next poll, so the caller can finish what it is doing
/// (e.g. send a reply) first.
pub fn request_reboot(target: RebootTarget) {
    REBOOT.signal(target);
}

/// Jump straight into the ROM USB bootloader. Used before the executor's
/// tasks exist (the power-on switch combo), where there is no supervisor yet.
pub fn enter_bootloader() -> ! {
    info!("system: entering USB bootloader");
    // The ROM restarts through the watchdog, both now and after it flashes a
    // `.uf2`. Clear our tag so the next boot reads that as a normal start,
    // not as a hang.
    embassy_rp::pac::WATCHDOG.scratch0().write_value(CAUSE_NONE);
    // (activity LED pin mask, disabled interfaces): 0, 0 = no activity LED,
    // both the mass-storage drive and PICOBOOT enabled, as on a cold boot.
    embassy_rp::rom_data::reset_to_usb_boot(0, 0);
    // The ROM call resets the chip and does not return.
    loop {
        cortex_m::asm::wfi();
    }
}

/// Router liveness stamp: low 32 bits of the uptime in ms at the router's last
/// loop iteration. 32 bits wrap after ~49 days; ages use `wrapping_sub`, so a
/// wrap is harmless. Thumbv6 has 32-bit atomic load/store, which is all this
/// needs.
static ROUTER_BEAT_MS: AtomicU32 = AtomicU32::new(0);

/// How often the router must check in, even with no input. The router's loop
/// wakes at least this often (see `app::router_task`).
pub const ROUTER_BEAT: Duration = Duration::from_secs(1);

/// Called by the router on every loop iteration.
pub fn router_alive() {
    ROUTER_BEAT_MS.store(now_ms(), Ordering::Relaxed);
}

fn now_ms() -> u32 {
    Instant::now().as_millis() as u32
}

/// The router counts as stalled after missing this many beats' worth of time.
/// Generous on purpose: a single-sector flash erase (sequential-storage GC on
/// a config push) blocks the core for tens of ms, never seconds.
const ROUTER_STALL_MS: u32 = 4_000;

/// Watchdog timeout. The RP2040 counter tops out at ~8.3 s.
const WATCHDOG_TIMEOUT: Duration = Duration::from_secs(8);

/// Supervisor feed / check period.
const FEED_PERIOD: Duration = Duration::from_millis(500);

/// Watchdog scratch register used to tell the next boot why we reset. The
/// bootrom uses scratch 4..=7 for its own reboot handshake, so stay below.
const CAUSE_SCRATCH: usize = 0;
// `enter_bootloader` writes scratch0 directly (it has no `Watchdog` handle).
const _: () = assert!(CAUSE_SCRATCH == 0);
const CAUSE_NONE: u32 = 0;
/// Set while the supervisor runs. A watchdog timeout with this tag still in
/// place means the executor stopped (it never got to write a better tag).
const CAUSE_RUNNING: u32 = 0x5255_4e21; // "RUN!"
const CAUSE_ROUTER_STALL: u32 = 0x5354_4c4c; // "STLL"
const CAUSE_REQUESTED: u32 = 0x5245_5144; // "REQD"

/// Why the previous run ended, as far as the watchdog knows.
#[derive(Clone, Copy, PartialEq, Eq, Debug, defmt::Format)]
pub enum BootCause {
    /// Power-on, a debugger reset, or the bootloader handing back control.
    Normal,
    /// A reboot asked for over USB.
    Requested,
    /// The router stopped responding, so the supervisor let the watchdog fire.
    RouterStall,
    /// The watchdog fired while the firmware was running and without the
    /// supervisor choosing to: the executor itself stopped (busy loop, panic,
    /// or hard fault).
    Hang,
}

/// Read and clear the reset cause. Call once at boot, before [`supervisor`].
pub fn boot_cause(wd: &mut Watchdog) -> BootCause {
    let tag = wd.get_scratch(CAUSE_SCRATCH);
    wd.set_scratch(CAUSE_SCRATCH, CAUSE_NONE);
    match (wd.reset_reason(), tag) {
        (None, _) => BootCause::Normal,
        (Some(_), CAUSE_REQUESTED) => BootCause::Requested,
        (Some(_), CAUSE_ROUTER_STALL) => BootCause::RouterStall,
        (Some(ResetReason::TimedOut), CAUSE_RUNNING) => BootCause::Hang,
        // Untagged: the ROM bootloader handing back control, or a debugger.
        (Some(_), _) => BootCause::Normal,
    }
}

/// Run the watchdog and serve reboot requests. Never returns.
///
/// Start it last in `main`, after the boot sequence: a hang during boot then
/// can't turn into a reboot loop, and the power-on bootloader combo is always
/// reachable.
pub async fn supervisor(mut wd: Watchdog) -> ! {
    // Halting the cores under a debugger must not trip the watchdog.
    wd.pause_on_debug(true);
    // Count the router as alive from the moment we start watching it.
    router_alive();
    wd.set_scratch(CAUSE_SCRATCH, CAUSE_RUNNING);
    wd.start(WATCHDOG_TIMEOUT);
    let mut tick = Ticker::every(FEED_PERIOD);
    let mut stalled = false;
    loop {
        match select(tick.next(), REBOOT.wait()).await {
            Either::First(()) => {
                let age = now_ms().wrapping_sub(ROUTER_BEAT_MS.load(Ordering::Relaxed));
                if age <= ROUTER_STALL_MS {
                    wd.feed(WATCHDOG_TIMEOUT);
                } else if !stalled {
                    // Stop feeding: the watchdog resets the chip within
                    // WATCHDOG_TIMEOUT. Leave a note for the next boot.
                    stalled = true;
                    warn!("system: router silent for {=u32} ms, letting the watchdog reset", age);
                    wd.set_scratch(CAUSE_SCRATCH, CAUSE_ROUTER_STALL);
                }
            }
            Either::Second(RebootTarget::Firmware) => {
                info!("system: rebooting");
                wd.set_scratch(CAUSE_SCRATCH, CAUSE_REQUESTED);
                wd.trigger_reset();
            }
            Either::Second(RebootTarget::Bootloader) => enter_bootloader(),
        }
    }
}
