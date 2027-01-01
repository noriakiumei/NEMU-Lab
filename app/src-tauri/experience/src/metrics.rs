use serde::Serialize;
#[derive(Serialize)]
pub struct ProcessSample {
    pub cpu_ms: u64,
    pub working_set: usize,
    pub private_bytes: usize,
}
/// Windows の現在の Rust プロセスだけ。UI を開いて操作したときにだけ取得する。
pub fn process_sample() -> Option<ProcessSample> {
    use std::ffi::c_void;
    #[repr(C)]
    #[derive(Default)]
    struct Counters {
        size: u32,
        faults: u32,
        peak: usize,
        working: usize,
        quota: [usize; 4],
        pagefile: usize,
        peak_pagefile: usize,
        private: usize,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn GetProcessTimes(
            process: *mut c_void,
            creation: *mut u64,
            exit: *mut u64,
            kernel: *mut u64,
            user: *mut u64,
        ) -> i32;
        fn K32GetProcessMemoryInfo(process: *mut c_void, info: *mut Counters, size: u32) -> i32;
    }
    let size = std::mem::size_of::<Counters>() as u32;
    let mut info = Counters {
        size,
        ..Default::default()
    };
    let (mut creation, mut exit, mut kernel, mut user) = (0, 0, 0, 0);
    // FILETIME は連続した2つの DWORD。値は100 ns単位で、有効な擬似ハンドルを閉じない。
    unsafe {
        let process = GetCurrentProcess();
        if GetProcessTimes(process, &mut creation, &mut exit, &mut kernel, &mut user) == 0
            || K32GetProcessMemoryInfo(process, &mut info, size) == 0
        {
            return None;
        }
    }
    Some(ProcessSample {
        cpu_ms: (kernel + user) / 10000,
        working_set: info.working,
        private_bytes: info.private,
    })
}
