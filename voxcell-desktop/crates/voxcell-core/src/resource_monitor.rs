//! Pure process-tree resource rollup and compact formatting for RUNE desktop.
//!
//! Mirrors `src/utils/resourceMonitor.ts` so native RUNE desktop and web
//! surfaces share identical rollup math, severity thresholds, and badge copy.

use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResourceSeverity {
    Idle,
    Normal,
    High,
    Runaway,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProcessSample {
    pub pid: u32,
    pub ppid: u32,
    pub cpu_percent: f32,
    pub rss_bytes: u64,
    pub command: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProcessRootSpec {
    pub pid: u32,
    pub label: String,
    pub task_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProcessTreeRollup {
    pub root_pid: u32,
    pub label: String,
    pub task_id: Option<String>,
    pub cpu_percent: f32,
    pub rss_bytes: u64,
    pub process_count: usize,
    pub pids: Vec<u32>,
    pub command: String,
    pub alive: bool,
    pub severity: ResourceSeverity,
}

pub fn classify_os_severity(cpu_percent: f32, rss_bytes: u64) -> ResourceSeverity {
    if !cpu_percent.is_finite() {
        return ResourceSeverity::Idle;
    }
    if cpu_percent >= 85.0 || rss_bytes >= 1536 * 1024 * 1024 {
        ResourceSeverity::Runaway
    } else if cpu_percent >= 35.0 || rss_bytes >= 512 * 1024 * 1024 {
        ResourceSeverity::High
    } else if cpu_percent < 0.5 && rss_bytes < 16 * 1024 * 1024 {
        ResourceSeverity::Idle
    } else {
        ResourceSeverity::Normal
    }
}

pub fn format_compact_bytes(bytes: u64) -> String {
    const KB: u64 = 1024;
    const MB: u64 = 1024 * 1024;
    const GB: u64 = 1024 * 1024 * 1024;
    if bytes == 0 {
        return "0B".to_string();
    }
    if bytes >= GB {
        format!("{:.1}GB", bytes as f64 / GB as f64)
    } else if bytes >= MB {
        format!("{}MB", (bytes as f64 / MB as f64).round() as u64)
    } else if bytes >= KB {
        format!("{}KB", (bytes as f64 / KB as f64).round() as u64)
    } else {
        format!("{}B", bytes)
    }
}

pub fn format_os_badge(rollup: &ProcessTreeRollup) -> String {
    if !rollup.alive {
        return "Exited".to_string();
    }
    let cpu = rollup.cpu_percent.max(0.0).round() as u64;
    if cpu == 0 && rollup.rss_bytes == 0 {
        return "Idle".to_string();
    }
    format!("{}% · {}", cpu, format_compact_bytes(rollup.rss_bytes))
}

/// Aggregates CPU % and RSS across each root PID and all transitive descendants.
/// Handles cycles, duplicate PIDs, and missing/exited roots gracefully.
pub fn rollup_process_tree(
    samples: &[ProcessSample],
    roots: &[ProcessRootSpec],
) -> Vec<ProcessTreeRollup> {
    let mut by_pid: HashMap<u32, &ProcessSample> = HashMap::with_capacity(samples.len());
    let mut children_by_ppid: HashMap<u32, Vec<u32>> = HashMap::new();

    for s in samples {
        if s.pid == 0 {
            continue;
        }
        by_pid.insert(s.pid, s);
        if s.ppid > 0 && s.ppid != s.pid {
            children_by_ppid.entry(s.ppid).or_default().push(s.pid);
        }
    }

    let mut out = Vec::with_capacity(roots.len());
    for root in roots {
        let Some(root_sample) = by_pid.get(&root.pid) else {
            out.push(ProcessTreeRollup {
                root_pid: root.pid,
                label: root.label.clone(),
                task_id: root.task_id.clone(),
                cpu_percent: 0.0,
                rss_bytes: 0,
                process_count: 0,
                pids: Vec::new(),
                command: String::new(),
                alive: false,
                severity: ResourceSeverity::Idle,
            });
            continue;
        };

        let mut visited: HashSet<u32> = HashSet::new();
        let mut stack: Vec<u32> = vec![root.pid];
        let mut total_cpu: f32 = 0.0;
        let mut total_rss: u64 = 0;
        let mut pids: Vec<u32> = Vec::new();

        while let Some(cur) = stack.pop() {
            if !visited.insert(cur) {
                continue;
            }
            if let Some(proc_sample) = by_pid.get(&cur) {
                if proc_sample.cpu_percent.is_finite() && proc_sample.cpu_percent > 0.0 {
                    total_cpu += proc_sample.cpu_percent;
                }
                total_rss = total_rss.saturating_add(proc_sample.rss_bytes);
                pids.push(cur);
                if let Some(kids) = children_by_ppid.get(&cur) {
                    for &kid in kids {
                        if !visited.contains(&kid) {
                            stack.push(kid);
                        }
                    }
                }
            }
        }

        let rounded_cpu = (total_cpu * 10.0).round() / 10.0;
        out.push(ProcessTreeRollup {
            root_pid: root.pid,
            label: root.label.clone(),
            task_id: root.task_id.clone(),
            cpu_percent: rounded_cpu,
            rss_bytes: total_rss,
            process_count: pids.len(),
            pids,
            command: root_sample.command.clone(),
            alive: true,
            severity: classify_os_severity(rounded_cpu, total_rss),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rolls_up_descendants_and_handles_missing_and_cycles() {
        let samples = vec![
            ProcessSample {
                pid: 100,
                ppid: 1,
                cpu_percent: 4.5,
                rss_bytes: 50 * 1024 * 1024,
                command: "node".into(),
            },
            ProcessSample {
                pid: 101,
                ppid: 100,
                cpu_percent: 12.2,
                rss_bytes: 120 * 1024 * 1024,
                command: "blender".into(),
            },
            ProcessSample {
                pid: 102,
                ppid: 101,
                cpu_percent: 3.3,
                rss_bytes: 30 * 1024 * 1024,
                command: "python3".into(),
            },
            // Synthetic cycle test
            ProcessSample {
                pid: 200,
                ppid: 201,
                cpu_percent: 1.0,
                rss_bytes: 10 * 1024 * 1024,
                command: "cyc-a".into(),
            },
            ProcessSample {
                pid: 201,
                ppid: 200,
                cpu_percent: 2.0,
                rss_bytes: 10 * 1024 * 1024,
                command: "cyc-b".into(),
            },
        ];

        let roots = vec![
            ProcessRootSpec {
                pid: 100,
                label: "Build Job".into(),
                task_id: Some("t1".into()),
            },
            ProcessRootSpec {
                pid: 9999,
                label: "Exited Job".into(),
                task_id: Some("t2".into()),
            },
            ProcessRootSpec {
                pid: 200,
                label: "Cycle".into(),
                task_id: None,
            },
        ];

        let res = rollup_process_tree(&samples, &roots);
        assert_eq!(res.len(), 3);
        assert!(res[0].alive);
        assert_eq!(res[0].process_count, 3);
        assert!((res[0].cpu_percent - 20.0).abs() < 0.05);
        assert_eq!(res[0].rss_bytes, 200 * 1024 * 1024);
        assert_eq!(format_os_badge(&res[0]), "20% · 200MB");

        assert!(!res[1].alive);
        assert_eq!(format_os_badge(&res[1]), "Exited");

        assert!(res[2].alive);
        assert_eq!(res[2].process_count, 2);
        assert!((res[2].cpu_percent - 3.0).abs() < 0.05);
    }
}
