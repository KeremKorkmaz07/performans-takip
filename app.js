// =========================================================================
// İLERİ DÖNÜK VERİ ŞEMASI, ORTAK ALTYAPI VE SERİ / TAKVİM MOTORU
// =========================================================================
const CURRENT_SCHEMA_VERSION = 5;
const STORAGE_KEY = 'performans_takip_v2_lbs';
const LEGACY_STORAGE_KEYS = ['performans_takip_v1', 'performans_takip'];
const BACKUP_STORAGE_KEY = 'performans_takip_auto_backup';
const KG_TO_LBS = 2.2046226218;
const WEEKLY_STREAK_MIN_DAYS = 2;

const DEFAULT_STREAK_COLORS = {
    activeDay: '#10b981',
    weekGoal: '#10b981',
    flame: '#f59e0b'
};

// Opsiyonel bulut / leaderboard sabitleri
const CLOUD_BACKUP_URL = 'BURAYA_APPS_SCRIPT_WEB_APP_URL_YAPISTIR';
const CLOUD_USER_ID_KEY = 'performans_takip_cloud_user_id';
const CLOUD_USER_NAME_KEY = 'performans_takip_cloud_user_name';

const LEADERBOARD_API_URL = '';
const LEADERBOARD_NICK_KEY = 'performans_takip_lb_nick';
const LEADERBOARD_DEVICE_ID_KEY = 'performans_takip_lb_device_id';

let appState = null;
let currentEditingExerciseId = null;
let currentChartExerciseId = null;
let tabModalMode = 'add';
let chartInstance = null;
let exerciseSortable = null;
let isExportingPdf = false;

// Kayıpsız dönüşüm için modal içi tam hassasiyetli durum değişkenleri
let quickInputUnit = 'lbs';
let quickExactLbs = 0;
let newExInputUnit = 'lbs';
let newExExactLbs = 90;
let selectedSourceRecordGroupId = null;
let selectedSourceExerciseName = '';

// =========================================================================
// BİRİM DÖNÜŞÜM YARDIMCILARI (KAYIPSIZ & HASSAS)
// =========================================================================
function kgToLbsExact(kg) {
    return (parseFloat(kg) || 0) * KG_TO_LBS;
}

function lbsToKgExact(lbs) {
    return (parseFloat(lbs) || 0) / KG_TO_LBS;
}

function formatCleanNumber(num, isKg = false) {
    const val = parseFloat(num) || 0;
    if (isKg) {
        const nearestHalf = Math.round(val * 2) / 2;
        if (Math.abs(val - nearestHalf) <= 0.025) {
            return nearestHalf;
        }
    }
    return Math.round(val * 100) / 100;
}

function getDisplayUnit() {
    return (appState && (appState.displayUnit === 'kg' || appState.displayUnit === 'lbs'))
        ? appState.displayUnit
        : 'lbs';
}

function getExerciseDisplayUnit(exercise) {
    if (exercise && (exercise.displayUnit === 'lbs' || exercise.displayUnit === 'kg')) {
        return exercise.displayUnit;
    }
    return getDisplayUnit();
}

function formatWeightValue(lbsVal, unit = null) {
    const targetUnit = unit || getDisplayUnit();
    if (targetUnit === 'kg') {
        return formatCleanNumber(lbsToKgExact(lbsVal), true);
    }
    return formatCleanNumber(lbsVal, false);
}

function formatWeightWithUnit(lbsVal, unit = null) {
    const targetUnit = unit || getDisplayUnit();
    return `${formatWeightValue(lbsVal, targetUnit)} ${targetUnit}`;
}

function calculate1RM(weightLbs, reps) {
    const w = parseFloat(weightLbs) || 0;
    const r = parseInt(reps, 10) || 0;
    if (w === 0) return 0;
    if (r === 1) return w;
    return w * (1 + 0.0333 * r);
}

function generateId(prefix = 'id') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
}

function isValidHexColor(hex) {
    return typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex.trim());
}

// =========================================================================
// BAĞLANTILI KAYIT GRUBU YARDIMCILARI (RECORD GROUP)
// =========================================================================
function ensureExerciseRecordGroupId(exercise) {
    if (!exercise) return generateId('grp');
    if (!exercise.recordGroupId || typeof exercise.recordGroupId !== 'string') {
        exercise.recordGroupId = generateId('grp');
    }
    return exercise.recordGroupId;
}

function normalizeRecordEntry(rec, fallbackId = null) {
    const w = parseFloat(rec && rec.weight) || 0;
    const r = parseInt(rec && rec.reps, 10) || 1;
    const est = (rec && typeof rec.estimated1RM === 'number' && !isNaN(rec.estimated1RM))
        ? rec.estimated1RM
        : calculate1RM(w, r);

    return {
        id: (rec && rec.id) || fallbackId || generateId('rec'),
        timestamp: (rec && rec.timestamp) || new Date().toISOString(),
        weight: w,
        reps: r,
        estimated1RM: est,
        note: (rec && typeof rec.note === 'string') ? rec.note.trim() : ''
    };
}

function getUnifiedRecordsForGroup(groupId) {
    if (!groupId || !appState) return [];
    const seenIds = new Set();
    const seenSignatures = new Set();
    const collected = [];

    (appState.profiles || []).forEach(prof => {
        (prof.tabs || []).forEach(tab => {
            (tab.exercises || []).forEach(ex => {
                if (ex.recordGroupId !== groupId) return;
                (ex.records || []).forEach(rec => {
                    const norm = normalizeRecordEntry(rec);
                    const sig = `${norm.timestamp}|${norm.weight}|${norm.reps}|${norm.note}`;
                    if (seenIds.has(norm.id) || seenSignatures.has(sig)) return;
                    seenIds.add(norm.id);
                    seenSignatures.add(sig);
                    collected.push(norm);
                });
            });
        });
    });

    return collected.sort((a, b) => {
        const tA = new Date(a.timestamp).getTime() || 0;
        const tB = new Date(b.timestamp).getTime() || 0;
        return tA - tB;
    });
}

function syncGroupRecordsEverywhere(groupId, recordsList) {
    if (!groupId || !appState) return;
    const nowIso = new Date().toISOString();
    const sorted = [...(recordsList || [])]
        .map(r => normalizeRecordEntry(r))
        .sort((a, b) => (new Date(a.timestamp).getTime() || 0) - (new Date(b.timestamp).getTime() || 0));

    (appState.profiles || []).forEach(prof => {
        (prof.tabs || []).forEach(tab => {
            let tabModified = false;
            (tab.exercises || []).forEach(ex => {
                if (ex.recordGroupId === groupId) {
                    ex.records = sorted.map(r => ({
                        id: r.id,
                        timestamp: r.timestamp,
                        weight: r.weight,
                        reps: r.reps,
                        estimated1RM: r.estimated1RM,
                        note: r.note || ''
                    }));
                    ex.updatedAt = nowIso;
                    tabModified = true;
                }
            });
            if (tabModified) {
                tab.updatedAt = nowIso;
            }
        });
    });
}

function syncAllLinkedGroups() {
    if (!appState || !Array.isArray(appState.profiles)) return;
    const groupCounts = new Map();

    appState.profiles.forEach(prof => {
        (prof.tabs || []).forEach(tab => {
            (tab.exercises || []).forEach(ex => {
                if (!ex.recordGroupId) return;
                groupCounts.set(ex.recordGroupId, (groupCounts.get(ex.recordGroupId) || 0) + 1);
            });
        });
    });

    groupCounts.forEach((count, groupId) => {
        if (count > 1) {
            const unified = getUnifiedRecordsForGroup(groupId);
            if (unified.length > 0) {
                syncGroupRecordsEverywhere(groupId, unified);
            }
        }
    });
}

function appendRecordToGroup(sourceExercise, recordData) {
    const groupId = ensureExerciseRecordGroupId(sourceExercise);
    const currentUnified = getUnifiedRecordsForGroup(groupId);
    const nextRecord = normalizeRecordEntry(recordData, generateId('rec'));
    const updatedList = [...currentUnified, nextRecord];
    syncGroupRecordsEverywhere(groupId, updatedList);
    return updatedList.length;
}

function getOtherProfileExercises(currentTabId = null) {
    const results = [];
    const seenGroups = new Set();

    (appState.profiles || []).forEach(prof => {
        (prof.tabs || []).forEach(tab => {
            if (currentTabId && tab.id === currentTabId) return;
            (tab.exercises || []).forEach(ex => {
                const grpId = ensureExerciseRecordGroupId(ex);
                if (seenGroups.has(grpId)) return;
                seenGroups.add(grpId);

                const unifiedRecords = getUnifiedRecordsForGroup(grpId);
                const recordsSource = unifiedRecords.length > 0 ? unifiedRecords : (ex.records || []);
                const latest = recordsSource.length > 0
                    ? recordsSource[recordsSource.length - 1]
                    : null;

                results.push({
                    id: ex.id,
                    name: ex.name,
                    recordGroupId: grpId,
                    profileName: prof.name,
                    tabName: tab.name,
                    displayUnit: getExerciseDisplayUnit(ex),
                    latestWeight: latest ? latest.weight : 0,
                    latestReps: latest ? latest.reps : 10,
                    recordsCount: recordsSource.length
                });
            });
        });
    });

    return results;
}

// =========================================================================
// İLERİ VE GERİYE DÖNÜK VERİ GÖÇÜ (SCHEMA MIGRATION ENGINE)
// =========================================================================
function migrateAndNormalizeState(rawInput) {
    if (!rawInput || typeof rawInput !== 'object' || !Array.isArray(rawInput.profiles) || rawInput.profiles.length === 0) {
        return getDefaultData();
    }

    const nowIso = new Date().toISOString();
    const globalUnit = (rawInput.displayUnit === 'kg' || rawInput.displayUnit === 'lbs')
        ? rawInput.displayUnit
        : 'lbs';

    const rawColors = (rawInput.streakSettings && rawInput.streakSettings.colors) || {};
    const streakSettings = {
        minDaysPerWeek: WEEKLY_STREAK_MIN_DAYS,
        colors: {
            activeDay: isValidHexColor(rawColors.activeDay) ? rawColors.activeDay.trim() : DEFAULT_STREAK_COLORS.activeDay,
            weekGoal: isValidHexColor(rawColors.weekGoal) ? rawColors.weekGoal.trim() : DEFAULT_STREAK_COLORS.weekGoal,
            flame: isValidHexColor(rawColors.flame) ? rawColors.flame.trim() : DEFAULT_STREAK_COLORS.flame
        }
    };

    const normalizedProfiles = rawInput.profiles.map((prof, pIdx) => {
        const rawTabs = Array.isArray(prof.tabs) ? prof.tabs : [];
        const normalizedTabs = rawTabs.map((tab, tIdx) => {
            const rawExercises = Array.isArray(tab.exercises) ? tab.exercises : [];
            const normalizedExercises = rawExercises.map((ex, eIdx) => {
                const rawRecords = Array.isArray(ex.records) ? ex.records : [];
                const normalizedRecords = rawRecords.map((rec, rIdx) => normalizeRecordEntry(rec, generateId(`rec_${rIdx}`)));

                const exDisplayUnit = (ex.displayUnit === 'kg' || ex.displayUnit === 'lbs')
                    ? ex.displayUnit
                    : globalUnit;

                return {
                    ...ex,
                    id: ex.id || generateId(`ex_${eIdx}`),
                    recordGroupId: (ex.recordGroupId && typeof ex.recordGroupId === 'string')
                        ? ex.recordGroupId
                        : generateId(`grp_${pIdx}_${tIdx}_${eIdx}`),
                    name: String(ex.name || 'İsimsiz Egzersiz'),
                    baseUnit: 'lbs',
                    displayUnit: exDisplayUnit,
                    createdAt: ex.createdAt || (normalizedRecords[0]?.timestamp || nowIso),
                    updatedAt: ex.updatedAt || nowIso,
                    records: normalizedRecords
                };
            });

            return {
                ...tab,
                id: tab.id || generateId(`tab_${tIdx}`),
                name: String(tab.name || `Gün ${tIdx + 1}`),
                createdAt: tab.createdAt || nowIso,
                updatedAt: tab.updatedAt || nowIso,
                exercises: normalizedExercises
            };
        });

        return {
            ...prof,
            id: prof.id || generateId(`prof_${pIdx}`),
            name: String(prof.name || `Profil ${pIdx + 1}`),
            createdAt: prof.createdAt || nowIso,
            updatedAt: prof.updatedAt || nowIso,
            tabs: normalizedTabs
        };
    });

    const validProfile = normalizedProfiles.find(p => p.id === rawInput.activeProfileId) || normalizedProfiles[0];
    const validTab = validProfile.tabs.find(t => t.id === rawInput.activeTabId) || validProfile.tabs[0] || null;

    return {
        ...rawInput,
        schemaVersion: CURRENT_SCHEMA_VERSION,
        baseUnit: 'lbs',
        displayUnit: globalUnit,
        streakSettings,
        activeProfileId: validProfile.id,
        activeTabId: validTab ? validTab.id : null,
        updatedAt: nowIso,
        profiles: normalizedProfiles
    };
}

function getDefaultData() {
    const now = Date.now();
    const dayMs = 86400000;
    const nowIso = new Date(now).toISOString();

    return {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        baseUnit: 'lbs',
        displayUnit: 'lbs',
        streakSettings: {
            minDaysPerWeek: WEEKLY_STREAK_MIN_DAYS,
            colors: { ...DEFAULT_STREAK_COLORS }
        },
        activeProfileId: 'prof_gym',
        activeTabId: 'tab_push',
        updatedAt: nowIso,
        profiles: [
            {
                id: 'prof_gym',
                name: 'Gym',
                createdAt: nowIso,
                updatedAt: nowIso,
                tabs: [
                    {
                        id: 'tab_push',
                        name: 'Push',
                        createdAt: nowIso,
                        updatedAt: nowIso,
                        exercises: [
                            {
                                id: 'ex_incline',
                                recordGroupId: 'grp_incline',
                                name: 'Incline Bench Press',
                                baseUnit: 'lbs',
                                displayUnit: 'lbs',
                                createdAt: nowIso,
                                updatedAt: nowIso,
                                records: [
                                    { id: 'r1', timestamp: new Date(now - 14 * dayMs).toISOString(), weight: 200, reps: 8, estimated1RM: calculate1RM(200, 8), note: '' },
                                    { id: 'r2', timestamp: new Date(now - 7 * dayMs).toISOString(), weight: 210, reps: 8, estimated1RM: calculate1RM(210, 8), note: 'Son tekrar yardımlı' },
                                    { id: 'r3', timestamp: new Date(now - 2 * dayMs).toISOString(), weight: 225, reps: 8, estimated1RM: calculate1RM(225, 8), note: '' }
                                ]
                            },
                            {
                                id: 'ex_dips',
                                recordGroupId: 'grp_dips',
                                name: 'Dips',
                                baseUnit: 'lbs',
                                displayUnit: 'lbs',
                                createdAt: nowIso,
                                updatedAt: nowIso,
                                records: [
                                    { id: 'r4', timestamp: new Date(now - 10 * dayMs).toISOString(), weight: 35, reps: 10, estimated1RM: calculate1RM(35, 10), note: '' },
                                    { id: 'r5', timestamp: new Date(now - 3 * dayMs).toISOString(), weight: 45, reps: 12, estimated1RM: calculate1RM(45, 12), note: '' }
                                ]
                            },
                            {
                                id: 'ex_lateral',
                                recordGroupId: 'grp_lateral',
                                name: 'Lateral Raise',
                                baseUnit: 'lbs',
                                displayUnit: 'lbs',
                                createdAt: nowIso,
                                updatedAt: nowIso,
                                records: [
                                    { id: 'r6', timestamp: new Date(now - 21 * dayMs).toISOString(), weight: 35, reps: 15, estimated1RM: calculate1RM(35, 15), note: '' },
                                    { id: 'r7', timestamp: new Date(now - 14 * dayMs).toISOString(), weight: 35, reps: 15, estimated1RM: calculate1RM(35, 15), note: '' },
                                    { id: 'r8', timestamp: new Date(now - 7 * dayMs).toISOString(), weight: 35, reps: 15, estimated1RM: calculate1RM(35, 15), note: '' },
                                    { id: 'r9', timestamp: new Date(now - 1 * dayMs).toISOString(), weight: 35, reps: 15, estimated1RM: calculate1RM(35, 15), note: '' }
                                ]
                            }
                        ]
                    },
                    {
                        id: 'tab_pull',
                        name: 'Pull',
                        createdAt: nowIso,
                        updatedAt: nowIso,
                        exercises: []
                    },
                    {
                        id: 'tab_legs',
                        name: 'Legs',
                        createdAt: nowIso,
                        updatedAt: nowIso,
                        exercises: []
                    }
                ]
            },
            {
                id: 'prof_cali',
                name: 'Calisthenics',
                createdAt: nowIso,
                updatedAt: nowIso,
                tabs: [
                    {
                        id: 'tab_cali_1',
                        name: 'Full Body',
                        createdAt: nowIso,
                        updatedAt: nowIso,
                        exercises: []
                    }
                ]
            }
        ]
    };
}

function loadState() {
    try {
        let raw = localStorage.getItem(STORAGE_KEY);

        if (!raw) {
            for (const legacyKey of LEGACY_STORAGE_KEYS) {
                const legacyData = localStorage.getItem(legacyKey);
                if (legacyData) {
                    raw = legacyData;
                    break;
                }
            }
        }

        if (!raw) {
            appState = getDefaultData();
            saveState();
            return;
        }

        const parsed = JSON.parse(raw);
        const oldVersion = parsed.schemaVersion || 1;

        if (oldVersion < CURRENT_SCHEMA_VERSION) {
            try {
                localStorage.setItem(BACKUP_STORAGE_KEY, raw);
            } catch (backupErr) {
                console.warn('Otomatik yedekleme atlandı:', backupErr);
            }
        }

        appState = migrateAndNormalizeState(parsed);
        syncAllLinkedGroups();
        saveState();
    } catch (e) {
        console.error('Veri yükleme hatası:', e);
        appState = getDefaultData();
    }
}

function saveState() {
    try {
        if (appState) {
            appState.schemaVersion = CURRENT_SCHEMA_VERSION;
            appState.updatedAt = new Date().toISOString();
        }
        localStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
    } catch (e) {
        showToast('Veri kaydedilirken bir hata oluştu!', 'error');
    }
}

// =========================================================================
// SERİ (STREAK) VE TAKVİM HESAPLAMA MOTORU (HAFTADA MİN. 2 GÜN)
// =========================================================================
function toLocalDateKey(dateInput) {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (isNaN(d.getTime())) return null;
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function parseDateKey(dateKey) {
    const [y, m, d] = String(dateKey).split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

function getMondayOfWeek(dateInput) {
    const d = dateInput instanceof Date ? new Date(dateInput) : new Date(dateInput);
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    const dayOfWeek = monday.getDay();
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    monday.setDate(monday.getDate() + diffToMonday);
    return monday;
}

function getStreakColors() {
    const c = (appState && appState.streakSettings && appState.streakSettings.colors) || {};
    return {
        activeDay: isValidHexColor(c.activeDay) ? c.activeDay : DEFAULT_STREAK_COLORS.activeDay,
        weekGoal: isValidHexColor(c.weekGoal) ? c.weekGoal : DEFAULT_STREAK_COLORS.weekGoal,
        flame: isValidHexColor(c.flame) ? c.flame : DEFAULT_STREAK_COLORS.flame
    };
}

function updateStreakColors(newColors) {
    if (!appState.streakSettings) {
        appState.streakSettings = { minDaysPerWeek: WEEKLY_STREAK_MIN_DAYS, colors: { ...DEFAULT_STREAK_COLORS } };
    }
    appState.streakSettings.colors = {
        activeDay: isValidHexColor(newColors.activeDay) ? newColors.activeDay : DEFAULT_STREAK_COLORS.activeDay,
        weekGoal: isValidHexColor(newColors.weekGoal) ? newColors.weekGoal : DEFAULT_STREAK_COLORS.weekGoal,
        flame: isValidHexColor(newColors.flame) ? newColors.flame : DEFAULT_STREAK_COLORS.flame
    };
    saveState();
}

function collectWorkoutActivity(profileId = 'all') {
    const dayStats = new Map();
    const profiles = (appState && appState.profiles) ? appState.profiles : [];
    profiles.forEach(prof => {
        if (profileId !== 'all' && prof.id !== profileId) return;

        (prof.tabs || []).forEach(tab => {
            (tab.exercises || []).forEach(ex => {
                (ex.records || []).forEach(rec => {
                    const key = toLocalDateKey(rec.timestamp);
                    if (!key) return;

                    if (!dayStats.has(key)) {
                        dayStats.set(key, {
                            dateKey: key,
                            setsCount: 0,
                            exercises: new Set(),
                            profiles: new Set(),
                            notes: []
                        });
                    }
                    const entry = dayStats.get(key);
                    entry.setsCount += 1;
                    entry.exercises.add(ex.name);
                    entry.profiles.add(prof.name);
                    if (rec.note && rec.note.trim()) {
                        entry.notes.push(rec.note.trim());
                    }
                });
            });
        });
    });

    return dayStats;
}

function computeWeeklyStreakSummary(profileId = 'all', minDays = WEEKLY_STREAK_MIN_DAYS) {
    const dayStats = collectWorkoutActivity(profileId);
    const activeDayKeys = Array.from(dayStats.keys()).sort();
    const weeksMap = new Map();

    activeDayKeys.forEach(key => {
        const dt = parseDateKey(key);
        const monday = getMondayOfWeek(dt);
        const weekKey = toLocalDateKey(monday);
        const sunday = new Date(monday);
        sunday.setDate(monday.getDate() + 6);

        if (!weeksMap.has(weekKey)) {
            weeksMap.set(weekKey, {
                weekKey,
                monday,
                sunday,
                days: new Set(),
                setsCount: 0
            });
        }
        const w = weeksMap.get(weekKey);
        w.days.add(key);
        w.setsCount += dayStats.get(key).setsCount;
    });

    const today = new Date();
    const currentMonday = getMondayOfWeek(today);
    const currentWeekKey = toLocalDateKey(currentMonday);
    const currentWeekObj = weeksMap.get(currentWeekKey) || {
        weekKey: currentWeekKey,
        monday: currentMonday,
        sunday: new Date(currentMonday.getFullYear(), currentMonday.getMonth(), currentMonday.getDate() + 6),
        days: new Set(),
        setsCount: 0
    };

    const currentWeekDaysCount = currentWeekObj.days.size;
    const currentWeekCompleted = currentWeekDaysCount >= minDays;

    let currentStreak = currentWeekCompleted ? 1 : 0;
    let checkMonday = new Date(currentMonday);
    checkMonday.setDate(checkMonday.getDate() - 7);

    while (true) {
        const wkKey = toLocalDateKey(checkMonday);
        const wk = weeksMap.get(wkKey);
        const daysInWeek = wk ? wk.days.size : 0;

        if (daysInWeek >= minDays) {
            currentStreak += 1;
            checkMonday.setDate(checkMonday.getDate() - 7);
        } else {
            break;
        }
    }

    const sortedWeeks = Array.from(weeksMap.values()).sort((a, b) => a.monday - b.monday);
    let bestStreak = 0;
    let runningStreak = 0;
    let prevMonday = null;

    sortedWeeks.forEach(wk => {
        const metGoal = wk.days.size >= minDays;
        if (!metGoal) {
            runningStreak = 0;
            prevMonday = wk.monday;
            return;
        }

        if (prevMonday) {
            const diffDays = Math.round((wk.monday - prevMonday) / 86400000);
            if (diffDays === 7) {
                runningStreak += 1;
            } else {
                runningStreak = 1;
            }
        } else {
            runningStreak = 1;
        }

        if (runningStreak > bestStreak) {
            bestStreak = runningStreak;
        }
        prevMonday = wk.monday;
    });

    const completedWeeksCount = sortedWeeks.filter(w => w.days.size >= minDays).length;

    return {
        currentStreak,
        bestStreak,
        completedWeeksCount,
        totalActiveDays: activeDayKeys.length,
        currentWeekDaysCount,
        currentWeekCompleted,
        minDays,
        dayStats,
        weeksMap,
        currentWeekKey
    };
}

function computeLastMonthWeeklyStreakScore(stateObj, profileId = 'all', minDays = WEEKLY_STREAK_MIN_DAYS) {
    const now = new Date();
    const cutoffMs = now.getTime() - 30 * 86400000;
    const dayStats = new Map();

    (stateObj.profiles || []).forEach(prof => {
        if (profileId !== 'all' && prof.id !== profileId) return;
        (prof.tabs || []).forEach(tab => {
            (tab.exercises || []).forEach(ex => {
                (ex.records || []).forEach(rec => {
                    const t = new Date(rec.timestamp).getTime();
                    if (isNaN(t) || t < cutoffMs) return;
                    const key = toLocalDateKey(new Date(t));
                    if (!key) return;
                    if (!dayStats.has(key)) {
                        dayStats.set(key, { setsCount: 0 });
                    }
                    dayStats.get(key).setsCount += 1;
                });
            });
        });
    });

    const weeksMap = new Map();
    Array.from(dayStats.keys()).sort().forEach(key => {
        const monday = getMondayOfWeek(parseDateKey(key));
        const wkKey = toLocalDateKey(monday);
        if (!weeksMap.has(wkKey)) {
            weeksMap.set(wkKey, { monday, days: new Set(), setsCount: 0 });
        }
        const w = weeksMap.get(wkKey);
        w.days.add(key);
        w.setsCount += dayStats.get(key).setsCount;
    });

    const currentMonday = getMondayOfWeek(now);
    const currentWeekKey = toLocalDateKey(currentMonday);
    const currentWeekDays = weeksMap.get(currentWeekKey)?.days.size || 0;

    let streakWeeks = currentWeekDays >= minDays ? 1 : 0;
    let checkMonday = new Date(currentMonday);
    checkMonday.setDate(checkMonday.getDate() - 7);

    while (checkMonday.getTime() >= cutoffMs - 7 * 86400000) {
        const wkKey = toLocalDateKey(checkMonday);
        const daysInWeek = weeksMap.get(wkKey)?.days.size || 0;
        if (daysInWeek >= minDays) {
            streakWeeks += 1;
            checkMonday.setDate(checkMonday.getDate() - 7);
        } else {
            break;
        }
    }

    const totalSetsLast30Days = Array.from(dayStats.values()).reduce((acc, d) => acc + d.setsCount, 0);

    return {
        streakWeeks,
        activeDaysLast30Days: dayStats.size,
        totalSetsLast30Days,
        currentWeekDays
    };
}

// =========================================================================
// YARDIMCI HESAPLAMALAR VE SEÇİCİLER (ANA SAYFA)
// =========================================================================
function getActiveProfile() {
    let prof = appState.profiles.find(p => p.id === appState.activeProfileId);
    if (!prof && appState.profiles.length > 0) {
        prof = appState.profiles[0];
        appState.activeProfileId = prof.id;
    }
    return prof;
}

function getActiveTab() {
    const prof = getActiveProfile();
    if (!prof) return null;
    let tab = prof.tabs.find(t => t.id === appState.activeTabId);
    if (!tab && prof.tabs.length > 0) {
        tab = prof.tabs[0];
        appState.activeTabId = tab.id;
    }
    return tab;
}

function calculateStreak(records) {
    if (!records || records.length === 0) return 0;
    const latest = records[records.length - 1];
    let streak = 0;
    for (let i = records.length - 1; i >= 0; i--) {
        const sameWeight = Math.abs(records[i].weight - latest.weight) < 0.0001;
        if (sameWeight && records[i].reps === latest.reps) {
            streak++;
        } else {
            break;
        }
    }
    return streak;
}

function formatDateShort(isoString) {
    const date = new Date(isoString);
    return date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
}

function formatDateFull(isoString) {
    const date = new Date(isoString);
    return date.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function escapeHTML(str) {
    return String(str ?? '').replace(/[&<>'"]/g, tag => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[tag]));
}

// =========================================================================
// ANA SAYFA ARAYÜZ (UI) RENDER FONKSİYONLARI
// =========================================================================
function renderApp() {
    if (!document.getElementById('exerciseList')) return;
    updateUnitToggleUI();
    renderProfiles();
    renderTabs();
    renderExercises();
}

function updateUnitToggleUI() {
    const btn = document.getElementById('unitToggleBtn');
    if (!btn) return;
    btn.textContent = getDisplayUnit().toUpperCase();
}

function toggleDisplayUnit() {
    const newUnit = getDisplayUnit() === 'lbs' ? 'kg' : 'lbs';
    appState.displayUnit = newUnit;

    appState.profiles.forEach(prof => {
        (prof.tabs || []).forEach(tab => {
            (tab.exercises || []).forEach(ex => {
                ex.displayUnit = newUnit;
                ex.updatedAt = new Date().toISOString();
            });
        });
    });

    saveState();
    renderApp();

    const chartModal = document.getElementById('chartModal');
    if (chartModal && !chartModal.classList.contains('hidden') && currentChartExerciseId) {
        openChartModal(currentChartExerciseId);
    }
    showToast(`Tüm hareketler: ${newUnit.toUpperCase()}`);
}

function toggleExerciseUnit(exerciseId) {
    const tab = getActiveTab();
    if (!tab) return;
    const ex = tab.exercises.find(e => e.id === exerciseId);
    if (!ex) return;

    const currentUnit = getExerciseDisplayUnit(ex);
    const nextUnit = currentUnit === 'lbs' ? 'kg' : 'lbs';
    ex.displayUnit = nextUnit;
    ex.updatedAt = new Date().toISOString();
    saveState();
    renderExercises();
    showToast(`${ex.name}: ${nextUnit.toUpperCase()} olarak ayarlandı`);
}

function renderProfiles() {
    const select = document.getElementById('profileSelect');
    const deleteBtn = document.getElementById('deleteProfileBtn');
    const activeProf = getActiveProfile();

    if (!select) return;
    select.innerHTML = '';
    appState.profiles.forEach(prof => {
        const option = document.createElement('option');
        option.value = prof.id;
        option.textContent = prof.name;
        if (activeProf && prof.id === activeProf.id) {
            option.selected = true;
        }
        select.appendChild(option);
    });

    if (deleteBtn) {
        if (appState.profiles.length > 1) {
            deleteBtn.classList.remove('hidden');
        } else {
            deleteBtn.classList.add('hidden');
        }
    }
}

function renderTabs() {
    const container = document.getElementById('tabsContainer');
    const manageBtn = document.getElementById('manageTabBtn');
    const prof = getActiveProfile();
    const activeTab = getActiveTab();

    if (!container) return;
    container.innerHTML = '';
    if (!prof || prof.tabs.length === 0) {
        if (manageBtn) manageBtn.classList.add('hidden');
        return;
    }
    if (manageBtn) manageBtn.classList.remove('hidden');

    prof.tabs.forEach(tab => {
        const isActive = activeTab && tab.id === activeTab.id;
        const btn = document.createElement('button');
        btn.onclick = () => switchTab(tab.id);
        btn.className = isActive
            ? 'px-4 py-2.5 rounded-t-xl bg-zinc-900 text-emerald-400 font-bold text-sm border-t border-x border-zinc-800 relative -mb-[1px] transition shrink-0'
            : 'px-4 py-2.5 rounded-t-xl text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900/50 font-medium text-sm transition shrink-0';
        btn.textContent = tab.name;
        container.appendChild(btn);
    });
}

function renderExercises() {
    const listEl = document.getElementById('exerciseList');
    const addBtn = document.getElementById('addExerciseBtn');
    const activeTab = getActiveTab();

    if (!listEl) return;

    if (exerciseSortable) {
        exerciseSortable.destroy();
        exerciseSortable = null;
    }

    listEl.innerHTML = '';

    if (!activeTab) {
        if (addBtn) addBtn.classList.add('hidden');
        listEl.innerHTML = `
            <div class="text-center py-12 px-4 bg-zinc-900/50 border border-zinc-800/80 rounded-2xl">
                <p class="text-zinc-400 text-sm mb-3">Bu profilde henüz bir antrenman günü yok.</p>
                <button onclick="openTabActionModal('add')" class="px-4 py-2 rounded-xl bg-emerald-500 text-zinc-950 font-bold text-xs">+ İlk Günü Ekle</button>
            </div>
        `;
        return;
    }

    if (addBtn) addBtn.classList.remove('hidden');

    if (activeTab.exercises.length === 0) {
        listEl.innerHTML = `
            <div class="text-center py-10 px-4 bg-zinc-900/40 border border-zinc-800/60 rounded-2xl">
                <p class="text-zinc-400 text-sm"><strong>${escapeHTML(activeTab.name)}</strong> gününde henüz egzersiz bulunmuyor.</p>
                <p class="text-zinc-500 text-xs mt-1">Aşağıdaki butonu kullanarak ilk hareketini ekleyebilirsin.</p>
            </div>
        `;
        return;
    }

    activeTab.exercises.forEach(ex => {
        const hasRecords = ex.records && ex.records.length > 0;
        const latest = hasRecords ? ex.records[ex.records.length - 1] : { weight: 0, reps: 0, estimated1RM: 0 };
        const streak = calculateStreak(ex.records);
        const exUnit = getExerciseDisplayUnit(ex);

        const card = document.createElement('div');
        card.dataset.exerciseId = ex.id;
        card.className = 'bg-zinc-900/90 hover:bg-zinc-900 border border-zinc-800/90 rounded-2xl p-3.5 sm:p-4 flex flex-col gap-3 shadow-sm transition group';

        card.innerHTML = `
            <div class="w-full flex items-center gap-2">
                <!-- Spotify Tarzı Sürükle-Bırak Tutma İkonu -->
                <div class="drag-handle touch-none select-none cursor-grab active:cursor-grabbing shrink-0 p-1.5 -ml-1 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800/80 transition" title="Sıralamak için sürükle">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" d="M4 8h16M4 16h16"/>
                    </svg>
                </div>

                <button onclick="openChartModal('${ex.id}')" class="flex-1 min-w-0 text-left flex items-center justify-between gap-2 group/title">
                    <span class="font-bold text-base text-zinc-100 group-hover/title:text-emerald-400 leading-snug break-words transition">${escapeHTML(ex.name)}</span>
                    <span class="shrink-0 p-1.5 rounded-lg bg-zinc-950/80 border border-zinc-800/80 text-zinc-400 group-hover/title:text-emerald-400 group-hover/title:border-emerald-500/30 transition">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M7 12l3-3 3 3 4-4M8 21l4-4 4 4M3 4h18M4 4h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V4z"/>
                        </svg>
                    </span>
                </button>
            </div>

            <div class="flex items-center justify-between gap-1.5 pt-2.5 border-t border-zinc-800/60">
                <div class="flex items-center gap-1.5 min-w-0">
                    <button onclick="openQuickEditModal('${ex.id}')" title="Ağırlık ve Tekrarı Güncelle" class="px-3 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 hover:border-emerald-500/40 text-xs sm:text-sm font-bold text-white flex items-center gap-1.5 transition active:scale-95">
                        <span class="text-emerald-400">${formatWeightWithUnit(latest.weight, exUnit)}</span>
                        <span class="text-zinc-600">•</span>
                        <span>${latest.reps} rep</span>
                    </button>
                    <button onclick="toggleExerciseUnit('${ex.id}')" title="Bu hareketin kalıcı birimini değiştir (LBS / KG)" class="px-2 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 hover:border-emerald-500/40 text-[11px] font-extrabold text-zinc-300 hover:text-emerald-400 transition active:scale-95 uppercase shrink-0">
                        ${exUnit}
                    </button>
                </div>

                <div class="flex items-center gap-1.5 shrink-0">
                    <div title="Aynı ağırlık ve tekrarda ardışık seans sayısı" class="px-2 py-2 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 text-xs font-extrabold flex items-center gap-1 select-none">
                        <svg class="w-3.5 h-3.5 fill-amber-400/20" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.777 17.656 7.343A7.975 7.975 0 0120 13a7.975 7.975 0 01-2.343 5.657z"/>
                        </svg>
                        <span>${streak}x</span>
                    </div>

                    <button onclick="logSameSet('${ex.id}')" title="Aynı ağırlık ve tekrarı tekrar kaydet (Same)" class="h-9 px-2.5 sm:px-3.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500 text-emerald-400 hover:text-zinc-950 border border-emerald-500/30 hover:border-emerald-500 font-bold text-xs flex items-center gap-1.5 transition active:scale-90">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/>
                        </svg>
                        <span class="hidden sm:inline">Same</span>
                    </button>
                </div>
            </div>
        `;

        listEl.appendChild(card);
    });

    initExerciseSortable();
}

function initExerciseSortable() {
    const listEl = document.getElementById('exerciseList');
    if (!listEl || typeof Sortable === 'undefined') return;

    const activeTab = getActiveTab();
    if (!activeTab || !Array.isArray(activeTab.exercises) || activeTab.exercises.length < 2) return;

    exerciseSortable = Sortable.create(listEl, {
        handle: '.drag-handle',
        animation: 180,
        ghostClass: 'opacity-40',
        chosenClass: 'ring-2',
        dragClass: 'shadow-2xl',
        onEnd: function () {
            const tab = getActiveTab();
            if (!tab) return;

            const orderedIds = Array.from(listEl.children)
                .map(el => el.dataset.exerciseId)
                .filter(Boolean);

            const byId = new Map(tab.exercises.map(ex => [ex.id, ex]));
            const reordered = orderedIds.map(id => byId.get(id)).filter(Boolean);

            if (reordered.length === tab.exercises.length) {
                tab.exercises = reordered;
                tab.updatedAt = new Date().toISOString();
                saveState();
            }
        }
    });
}

// =========================================================================
// KULLANICI ETKİLEŞİMLERİ (AKSİYONLAR)
// =========================================================================
function logSameSet(exerciseId) {
    const tab = getActiveTab();
    if (!tab) return;
    const ex = tab.exercises.find(e => e.id === exerciseId);
    if (!ex || !Array.isArray(ex.records) || ex.records.length === 0) return;

    const latest = ex.records[ex.records.length - 1];
    const exUnit = getExerciseDisplayUnit(ex);
    const nowIso = new Date().toISOString();
    const newRecord = {
        id: generateId('rec'),
        timestamp: nowIso,
        weight: latest.weight,
        reps: latest.reps,
        estimated1RM: calculate1RM(latest.weight, latest.reps),
        note: ''
    };

    appendRecordToGroup(ex, newRecord);
    saveState();
    renderExercises();
    showToast(`Kaydedildi! (${formatWeightWithUnit(latest.weight, exUnit)} × ${latest.reps} rep)`);
}

function openQuickEditModal(exerciseId) {
    const tab = getActiveTab();
    const ex = tab.exercises.find(e => e.id === exerciseId);
    if (!ex) return;

    currentEditingExerciseId = exerciseId;
    const latest = ex.records.length > 0 ? ex.records[ex.records.length - 1] : { weight: 45, reps: 10 };

    document.getElementById('quickEditTitle').textContent = ex.name;
    document.getElementById('editRepsInput').value = latest.reps;
    const noteEl = document.getElementById('editNoteInput');
    if (noteEl) noteEl.value = '';

    quickInputUnit = getExerciseDisplayUnit(ex);
    quickExactLbs = parseFloat(latest.weight) || 0;
    document.getElementById('editWeightInput').value = quickInputUnit === 'kg'
        ? formatCleanNumber(lbsToKgExact(quickExactLbs), true)
        : formatCleanNumber(quickExactLbs, false);

    updateQuickUnitButtonsUI();
    updateLive1RMPreview();
    openModal('quickEditModal');
}

function onQuickWeightInput() {
    const rawVal = parseFloat(document.getElementById('editWeightInput').value) || 0;
    quickExactLbs = quickInputUnit === 'kg' ? kgToLbsExact(rawVal) : rawVal;
    updateLive1RMPreview();
}

function setQuickInputUnit(unit) {
    if (quickInputUnit === unit) return;
    const inputEl = document.getElementById('editWeightInput');
    quickInputUnit = unit;
    inputEl.value = unit === 'kg'
        ? formatCleanNumber(lbsToKgExact(quickExactLbs), true)
        : formatCleanNumber(quickExactLbs, false);
    updateQuickUnitButtonsUI();
    updateLive1RMPreview();
}

function updateQuickUnitButtonsUI() {
    const lbsBtn = document.getElementById('quickUnitLbsBtn');
    const kgBtn = document.getElementById('quickUnitKgBtn');
    if (!lbsBtn || !kgBtn) return;
    if (quickInputUnit === 'lbs') {
        lbsBtn.className = 'px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-500 text-zinc-950 transition';
        kgBtn.className = 'px-2.5 py-1 rounded-md text-[11px] font-bold text-zinc-400 hover:text-white transition';
    } else {
        kgBtn.className = 'px-2.5 py-1 rounded-md text-[11px] font-bold bg-emerald-500 text-zinc-950 transition';
        lbsBtn.className = 'px-2.5 py-1 rounded-md text-[11px] font-bold text-zinc-400 hover:text-white transition';
    }
}

function adjustInput(inputId, delta) {
    const el = document.getElementById(inputId);
    let val = parseFloat(el.value) || 0;
    val = Math.max(inputId === 'editRepsInput' ? 1 : 0, Math.round((val + delta) * 100) / 100);
    el.value = val;
    if (inputId === 'editWeightInput') {
        onQuickWeightInput();
    } else {
        updateLive1RMPreview();
    }
}

function updateLive1RMPreview() {
    const r = parseInt(document.getElementById('editRepsInput').value, 10) || 1;
    const estLbs = calculate1RM(quickExactLbs, r);

    const hintEl = document.getElementById('quickConversionHint');
    if (hintEl) {
        if (quickInputUnit === 'kg') {
            hintEl.innerHTML = `Dönüşüm: <strong class="text-emerald-400">${formatCleanNumber(quickExactLbs, false)} lbs</strong> olarak kaydedilecek`;
        } else {
            hintEl.textContent = `Karşılığı: ≈ ${formatCleanNumber(lbsToKgExact(quickExactLbs), true)} kg`;
        }
    }

    document.getElementById('live1RMValue').textContent = formatWeightWithUnit(estLbs, quickInputUnit);
}

function saveQuickEdit(event) {
    event.preventDefault();
    const tab = getActiveTab();
    const ex = tab.exercises.find(e => e.id === currentEditingExerciseId);
    if (!ex) return;

    const reps = parseInt(document.getElementById('editRepsInput').value, 10) || 1;
    const noteEl = document.getElementById('editNoteInput');
    const note = noteEl ? (noteEl.value || '').trim() : '';
    const weightLbs = quickExactLbs;
    const nowIso = new Date().toISOString();

    const newRecord = {
        id: generateId('rec'),
        timestamp: nowIso,
        weight: weightLbs,
        reps: reps,
        estimated1RM: calculate1RM(weightLbs, reps),
        note: note
    };

    appendRecordToGroup(ex, newRecord);
    saveState();
    closeModal('quickEditModal');
    renderExercises();
    const exUnit = getExerciseDisplayUnit(ex);
    showToast(`Kaydedildi (${formatWeightWithUnit(weightLbs, exUnit)})`);
}

// =========================================================================
// GRAFİK VE GEÇMİŞ MODALI (CHART.JS)
// =========================================================================
function openChartModal(exerciseId) {
    const tab = getActiveTab();
    const ex = tab.exercises.find(e => e.id === exerciseId);
    if (!ex) return;

    currentChartExerciseId = exerciseId;
    const exUnit = getExerciseDisplayUnit(ex);

    document.getElementById('chartModalTitle').textContent = ex.name;
    const chartUnitBtn = document.getElementById('chartUnitToggleBtn');
    if (chartUnitBtn) chartUnitBtn.textContent = exUnit.toUpperCase();

    const records = ex.records || [];
    const best1RMLbs = records.length > 0 ? Math.max(...records.map(r => r.estimated1RM)) : 0;
    const latest = records.length > 0 ? records[records.length - 1] : { weight: 0, reps: 0 };

    document.getElementById('statBest1RM').textContent = formatWeightWithUnit(best1RMLbs, exUnit);
    document.getElementById('statLatest').textContent = `${formatWeightWithUnit(latest.weight, exUnit)} × ${latest.reps}`;
    document.getElementById('statCount').textContent = `${records.length} seans`;

    renderHistoryList(ex, exUnit);
    openModal('chartModal');
    renderProgressionChart(records, exUnit);
}

function toggleChartExerciseUnit() {
    if (!currentChartExerciseId) return;
    toggleExerciseUnit(currentChartExerciseId);
    openChartModal(currentChartExerciseId);
}

function renderProgressionChart(records, unit) {
    const canvasEl = document.getElementById('progressionChart');
    if (!canvasEl) return;
    const ctx = canvasEl.getContext('2d');
    if (chartInstance) {
        chartInstance.destroy();
    }

    const labels = records.map((r, idx) => `${idx + 1}. (${formatDateShort(r.timestamp)})`);
    const dataPoints = records.map(r => formatWeightValue(r.estimated1RM, unit));

    const gradient = ctx.createLinearGradient(0, 0, 0, 200);
    gradient.addColorStop(0, 'rgba(16, 185, 129, 0.35)');
    gradient.addColorStop(1, 'rgba(16, 185, 129, 0.0)');

    chartInstance = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: `Tahmini 1RM (${unit})`,
                data: dataPoints,
                borderColor: '#10b981',
                backgroundColor: gradient,
                borderWidth: 3,
                pointBackgroundColor: records.map(r => (r.note && r.note.trim()) ? '#fbbf24' : '#09090b'),
                pointBorderColor: records.map(r => (r.note && r.note.trim()) ? '#fbbf24' : '#10b981'),
                pointBorderWidth: 2.5,
                pointRadius: 4.5,
                pointHoverRadius: 6,
                fill: true,
                tension: 0.3
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: '#18181b',
                    titleColor: '#a1a1aa',
                    bodyColor: '#ffffff',
                    borderColor: '#27272a',
                    borderWidth: 1,
                    padding: 10,
                    displayColors: false,
                    callbacks: {
                        label: function(context) {
                            const rec = records[context.dataIndex];
                            const lines = [
                                `Tahmini 1RM: ${formatWeightWithUnit(rec.estimated1RM, unit)}`,
                                `Set: ${formatWeightWithUnit(rec.weight, unit)} × ${rec.reps} tekrar`
                            ];
                            if (rec.note && rec.note.trim()) {
                                lines.push(`Not: ${rec.note.trim()}`);
                            }
                            return lines;
                        }
                    }
                }
            },
            scales: {
                x: {
                    grid: { color: 'rgba(39, 39, 42, 0.5)', drawBorder: false },
                    ticks: { color: '#71717a', font: { size: 10 } }
                },
                y: {
                    grid: { color: 'rgba(39, 39, 42, 0.5)', drawBorder: false },
                    ticks: {
                        color: '#71717a',
                        font: { size: 11 },
                        callback: value => `${value} ${unit}`
                    }
                }
            }
        }
    });
}

function renderHistoryList(exercise, unit) {
    const container = document.getElementById('historyList');
    if (!container) return;
    container.innerHTML = '';

    if (!exercise.records || exercise.records.length === 0) {
        container.innerHTML = '<p class="text-xs text-zinc-500 text-center py-4">Henüz kayıt yok.</p>';
        return;
    }

    const reversed = [...exercise.records].reverse();
    reversed.forEach((rec) => {
        const item = document.createElement('div');
        item.className = 'flex flex-col bg-zinc-950/90 border border-zinc-800/80 rounded-xl px-3.5 py-2.5 text-xs';

        const hasNote = rec.note && rec.note.trim().length > 0;
        const noteBlock = hasNote
            ? `<div class="mt-2 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-300/95 text-[11px] leading-snug break-words flex items-start gap-1.5">
                   <svg class="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                       <path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/>
                   </svg>
                   <span>${escapeHTML(rec.note.trim())}</span>
               </div>`
            : '';

        item.innerHTML = `
            <div class="flex items-center justify-between gap-2">
                <div class="flex flex-col min-w-0">
                    <span class="font-bold text-zinc-200 text-sm">${formatWeightWithUnit(rec.weight, unit)} × ${rec.reps} rep</span>
                    <span class="text-zinc-500 text-[11px] mt-0.5">${formatDateFull(rec.timestamp)}</span>
                </div>
                <div class="flex items-center gap-2.5 shrink-0">
                    <span class="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 font-bold">
                        1RM: ${formatWeightWithUnit(rec.estimated1RM, unit)}
                    </span>
                    <button onclick="deleteSingleRecord('${exercise.id}', '${rec.id}')" title="Bu kaydı sil" class="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition">
                        <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/></svg>
                    </button>
                </div>
            </div>
            ${noteBlock}
        `;
        container.appendChild(item);
    });
}

function deleteSingleRecord(exerciseId, recordId) {
    const tab = getActiveTab();
    if (!tab) return;
    const ex = tab.exercises.find(e => e.id === exerciseId);
    if (!ex) return;

    if (ex.records.length <= 1) {
        showToast('En az bir kayıt kalmalıdır. Egzersizi tamamen silebilirsiniz.', 'error');
        return;
    }

    const filtered = ex.records.filter(r => r.id !== recordId);
    if (ex.recordGroupId) {
        syncGroupRecordsEverywhere(ex.recordGroupId, filtered);
    } else {
        ex.records = filtered;
        ex.updatedAt = new Date().toISOString();
    }

    saveState();
    renderExercises();
    openChartModal(exerciseId);
    showToast('Kayıt silindi.');
}

// =========================================================================
// PROFİL, SEKME VE EGZERSİZ EKLEME / SİLME İŞLEMLERİ
// =========================================================================
function switchProfile(profileId) {
    appState.activeProfileId = profileId;
    const prof = getActiveProfile();
    appState.activeTabId = prof && prof.tabs.length > 0 ? prof.tabs[0].id : null;
    saveState();
    renderApp();
}

function switchTab(tabId) {
    appState.activeTabId = tabId;
    saveState();
    renderTabs();
    renderExercises();
}

function openNewProfileModal() {
    document.getElementById('newProfileName').value = '';
    openModal('newProfileModal');
}

function handleAddProfile(event) {
    event.preventDefault();
    const name = document.getElementById('newProfileName').value.trim();
    if (!name) return;

    const nowIso = new Date().toISOString();
    const newTabId = generateId('tab');
    const newProf = {
        id: generateId('prof'),
        name: name,
        createdAt: nowIso,
        updatedAt: nowIso,
        tabs: [
            { id: newTabId, name: 'Gün 1', createdAt: nowIso, updatedAt: nowIso, exercises: [] }
        ]
    };

    appState.profiles.push(newProf);
    appState.activeProfileId = newProf.id;
    appState.activeTabId = newTabId;
    saveState();
    closeModal('newProfileModal');
    renderApp();
    showToast(`"${name}" profili oluşturuldu!`);
}

function confirmDeleteProfile() {
    const prof = getActiveProfile();
    if (!prof || appState.profiles.length <= 1) return;

    openConfirmModal(
        'Profili Sil',
        `"${prof.name}" profilini ve içindeki tüm antrenman verilerini silmek istediğine emin misin?`,
        () => {
            appState.profiles = appState.profiles.filter(p => p.id !== prof.id);
            appState.activeProfileId = appState.profiles[0].id;
            const nextProf = getActiveProfile();
            appState.activeTabId = nextProf.tabs.length > 0 ? nextProf.tabs[0].id : null;
            saveState();
            renderApp();
            showToast('Profil silindi.');
        }
    );
}

function openTabActionModal(mode) {
    tabModalMode = mode;
    const input = document.getElementById('tabNameInput');
    const title = document.getElementById('tabModalTitle');
    const delBtn = document.getElementById('deleteTabBtn');

    if (mode === 'add') {
        title.textContent = 'Yeni Antrenman Günü Ekle';
        input.value = '';
        delBtn.classList.add('hidden');
    } else {
        const tab = getActiveTab();
        if (!tab) return;
        title.textContent = 'Sekmeyi Düzenle';
        input.value = tab.name;
        delBtn.classList.remove('hidden');
    }
    openModal('tabActionModal');
}

function handleTabSubmit(event) {
    event.preventDefault();
    const name = document.getElementById('tabNameInput').value.trim();
    if (!name) return;

    const nowIso = new Date().toISOString();
    const prof = getActiveProfile();
    if (tabModalMode === 'add') {
        const newTab = {
            id: generateId('tab'),
            name: name,
            createdAt: nowIso,
            updatedAt: nowIso,
            exercises: []
        };
        prof.tabs.push(newTab);
        prof.updatedAt = nowIso;
        appState.activeTabId = newTab.id;
        showToast(`"${name}" sekmesi eklendi.`);
    } else {
        const tab = getActiveTab();
        if (tab) {
            tab.name = name;
            tab.updatedAt = nowIso;
            showToast('Sekme adı güncellendi.');
        }
    }

    saveState();
    closeModal('tabActionModal');
    renderTabs();
    renderExercises();
}

function confirmDeleteTab() {
    const prof = getActiveProfile();
    const tab = getActiveTab();
    if (!prof || !tab) return;

    closeModal('tabActionModal');
    openConfirmModal(
        'Sekmeyi Sil',
        `"${tab.name}" sekmesini ve içindeki tüm egzersizleri silmek istediğine emin misin?`,
        () => {
            prof.tabs = prof.tabs.filter(t => t.id !== tab.id);
            appState.activeTabId = prof.tabs.length > 0 ? prof.tabs[0].id : null;
            saveState();
            renderTabs();
            renderExercises();
            showToast('Sekme silindi.');
        }
    );
}

function openAddExerciseModal() {
    selectedSourceRecordGroupId = null;
    selectedSourceExerciseName = '';
    const nameInput = document.getElementById('newExName');
    nameInput.value = '';
    nameInput.oninput = () => {
        if (selectedSourceRecordGroupId && nameInput.value.trim() !== selectedSourceExerciseName) {
            selectedSourceRecordGroupId = null;
            selectedSourceExerciseName = '';
            renderOtherProfileExercisePicker();
        }
    };

    const noteEl = document.getElementById('newExNote');
    if (noteEl) noteEl.value = '';
    newExInputUnit = getDisplayUnit();
    const defaultVal = newExInputUnit === 'kg' ? 40 : 90;
    newExExactLbs = newExInputUnit === 'kg' ? kgToLbsExact(defaultVal) : defaultVal;
    document.getElementById('newExWeight').value = defaultVal;
    document.getElementById('newExReps').value = '10';
    updateNewExUnitButtonsUI();
    updateNewExConversionHint();
    renderOtherProfileExercisePicker();
    openModal('addExerciseModal');
}

function renderOtherProfileExercisePicker() {
    const container = document.getElementById('otherProfileExercisesList');
    if (!container) return;

    const currentTab = getActiveTab();
    const candidates = getOtherProfileExercises(currentTab ? currentTab.id : null);
    container.innerHTML = '';

    if (candidates.length === 0) {
        container.innerHTML = '<p class="text-[11px] text-zinc-500">Diğer program/günlerde kayıtlı egzersiz bulunamadı.</p>';
        return;
    }

    candidates.forEach(item => {
        const isSelected = selectedSourceRecordGroupId && selectedSourceRecordGroupId === item.recordGroupId;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.onclick = () => selectExerciseFromOtherProfile(item);
        btn.className = isSelected
            ? 'w-full text-left px-3 py-2 rounded-xl bg-emerald-500/20 border border-emerald-500 text-emerald-300 text-xs flex items-center justify-between gap-2 transition'
            : 'w-full text-left px-3 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800/90 border border-zinc-800 text-zinc-200 text-xs flex items-center justify-between gap-2 transition';

        btn.innerHTML = `
            <div class="min-w-0">
                <div class="font-bold truncate">${escapeHTML(item.name)}</div>
                <div class="text-[10px] text-zinc-400 truncate">${escapeHTML(item.profileName)} › ${escapeHTML(item.tabName)} • ${item.recordsCount} kayıt</div>
            </div>
            <span class="shrink-0 px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-700/80 text-[10px] font-bold text-emerald-400">
                ${isSelected ? 'Seçildi (Bağlı)' : 'Seç'}
            </span>
        `;
        container.appendChild(btn);
    });
}

function selectExerciseFromOtherProfile(item) {
    selectedSourceRecordGroupId = item.recordGroupId;
    selectedSourceExerciseName = item.name;
    document.getElementById('newExName').value = item.name;
    newExInputUnit = item.displayUnit || getDisplayUnit();
    newExExactLbs = parseFloat(item.latestWeight) || 0;

    document.getElementById('newExWeight').value = newExInputUnit === 'kg'
        ? formatCleanNumber(lbsToKgExact(newExExactLbs), true)
        : formatCleanNumber(newExExactLbs, false);
    document.getElementById('newExReps').value = item.latestReps || 10;

    updateNewExUnitButtonsUI();
    updateNewExConversionHint();
    renderOtherProfileExercisePicker();
}

function onNewExWeightInput() {
    const rawVal = parseFloat(document.getElementById('newExWeight').value) || 0;
    newExExactLbs = newExInputUnit === 'kg' ? kgToLbsExact(rawVal) : rawVal;
    updateNewExConversionHint();
}

function setNewExInputUnit(unit) {
    if (newExInputUnit === unit) return;
    const inputEl = document.getElementById('newExWeight');
    newExInputUnit = unit;
    inputEl.value = unit === 'kg'
        ? formatCleanNumber(lbsToKgExact(newExExactLbs), true)
        : formatCleanNumber(newExExactLbs, false);
    updateNewExUnitButtonsUI();
    updateNewExConversionHint();
}

function updateNewExUnitButtonsUI() {
    const lbsBtn = document.getElementById('newExUnitLbsBtn');
    const kgBtn = document.getElementById('newExUnitKgBtn');
    if (!lbsBtn || !kgBtn) return;
    if (newExInputUnit === 'lbs') {
        lbsBtn.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500 text-zinc-950 transition';
        kgBtn.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold text-zinc-400 hover:text-white transition';
    } else {
        kgBtn.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500 text-zinc-950 transition';
        lbsBtn.className = 'px-1.5 py-0.5 rounded text-[10px] font-bold text-zinc-400 hover:text-white transition';
    }
}

function updateNewExConversionHint() {
    const hintEl = document.getElementById('newExConversionHint');
    if (!hintEl) return;
    hintEl.textContent = newExInputUnit === 'kg'
        ? `Kayıt: ${formatCleanNumber(newExExactLbs, false)} lbs`
        : `≈ ${formatCleanNumber(lbsToKgExact(newExExactLbs), true)} kg`;
}

function handleAddExercise(event) {
    event.preventDefault();
    const tab = getActiveTab();
    if (!tab) return;

    const name = document.getElementById('newExName').value.trim();
    const reps = parseInt(document.getElementById('newExReps').value, 10) || 1;
    const noteEl = document.getElementById('newExNote');
    const note = noteEl ? (noteEl.value || '').trim() : '';
    const weightLbs = newExExactLbs;
    const nowIso = new Date().toISOString();

    if (!name) return;

    const isLinked = Boolean(selectedSourceRecordGroupId);
    const recordGroupId = selectedSourceRecordGroupId || generateId('grp');
    const existingGroupRecords = isLinked ? getUnifiedRecordsForGroup(recordGroupId) : [];

    let initialRecords;
    if (isLinked && existingGroupRecords.length > 0) {
        initialRecords = existingGroupRecords.map(r => ({
            id: r.id,
            timestamp: r.timestamp,
            weight: r.weight,
            reps: r.reps,
            estimated1RM: r.estimated1RM,
            note: r.note || ''
        }));
    } else {
        initialRecords = [{
            id: generateId('rec'),
            timestamp: nowIso,
            weight: weightLbs,
            reps: reps,
            estimated1RM: calculate1RM(weightLbs, reps),
            note: note
        }];
    }

    const newEx = {
        id: generateId('ex'),
        recordGroupId: recordGroupId,
        name: name,
        baseUnit: 'lbs',
        displayUnit: newExInputUnit,
        createdAt: nowIso,
        updatedAt: nowIso,
        records: initialRecords
    };

    tab.exercises.push(newEx);
    tab.updatedAt = nowIso;

    if (isLinked) {
        syncGroupRecordsEverywhere(recordGroupId, initialRecords);
    }

    selectedSourceRecordGroupId = null;
    selectedSourceExerciseName = '';
    saveState();
    closeModal('addExerciseModal');
    renderExercises();

    if (isLinked && existingGroupRecords.length > 0) {
        showToast(`"${name}" bağlandı (${initialRecords.length} geçmiş kayıt aktarıldı)!`);
    } else {
        showToast(`"${name}" (${formatWeightWithUnit(weightLbs, newExInputUnit)}) eklendi!`);
    }
}

function confirmDeleteExercise() {
    const tab = getActiveTab();
    if (!tab) return;
    const ex = tab.exercises.find(e => e.id === currentChartExerciseId);
    if (!ex) return;

    closeModal('chartModal');
    openConfirmModal(
        'Egzersizi Sil',
        `"${ex.name}" egzersizini bu sekmeden silmek istediğine emin misin? (Diğer programlardaki kopyalarının kayıtları korunur.)`,
        () => {
            tab.exercises = tab.exercises.filter(e => e.id !== ex.id);
            tab.updatedAt = new Date().toISOString();
            saveState();
            renderExercises();
            showToast('Egzersiz bu sekmeden silindi.');
        }
    );
}

// =========================================================================
// YEDEKLEME (JSON EXPORT / IMPORT / RESET)
// =========================================================================
function exportData() {
    const dataStr = JSON.stringify(appState, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStr = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `performans-takip-yedek-${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('JSON yedeği indirildi!');
}

function importData(event, onSuccessCallback = null) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const parsed = JSON.parse(e.target.result);
            if (parsed && Array.isArray(parsed.profiles)) {
                appState = migrateAndNormalizeState(parsed);
                syncAllLinkedGroups();
                saveState();
                renderApp();
                if (typeof onSuccessCallback === 'function') onSuccessCallback();
                showToast('Yedek başarıyla yüklendi!');
            } else {
                showToast('Geçersiz yedek dosyası formatı!', 'error');
            }
        } catch (err) {
            showToast('Dosya okunamadı!', 'error');
        }
        event.target.value = '';
    };
    reader.readAsText(file);
}

function confirmResetData(onSuccessCallback = null) {
    openConfirmModal(
        'Örnek Verilere Sıfırla',
        'Mevcut tüm verilerin silinecek ve başlangıçtaki örnek antrenman programına dönülecek. Onaylıyor musun?',
        () => {
            appState = getDefaultData();
            saveState();
            renderApp();
            if (typeof onSuccessCallback === 'function') onSuccessCallback();
            showToast('Uygulama başlangıç verilerine sıfırlandı.');
        }
    );
}

// =========================================================================
// PDF PERFORMANS GRAFİKLERİ RAPORU OLUŞTURUCU
// =========================================================================
function drawRoundedRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
}

function fitText(ctx, text, maxWidth) {
    const str = String(text ?? '');
    if (ctx.measureText(str).width <= maxWidth) return str;
    let trimmed = str;
    while (trimmed.length > 1 && ctx.measureText(trimmed + '...').width > maxWidth) {
        trimmed = trimmed.slice(0, -1);
    }
    return trimmed + '...';
}

function createReportHeaderCanvas(stats) {
    const W = 1400;
    const H = 156;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    drawRoundedRect(ctx, 0, 0, W, H, 22);
    ctx.fillStyle = '#09090b';
    ctx.fill();

    drawRoundedRect(ctx, 28, 32, 12, 92, 6);
    ctx.fillStyle = '#10b981';
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.font = '800 34px Inter, sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText('PERFORMANS TAKİP — GELİŞİM & 1RM GRAFİK RAPORU', 58, 32);

    const dateStr = new Date().toLocaleDateString('tr-TR', {
        day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
    ctx.fillStyle = '#a1a1aa';
    ctx.font = '500 20px Inter, sans-serif';
    ctx.fillText(
        `Rapor Tarihi: ${dateStr}   •   ${stats.profileCount} Program   •   ${stats.tabCount} Antrenman Günü   •   ${stats.exerciseCount} Hareket`,
        58,
        84
    );

    return canvas;
}

function createSectionBannerCanvas(profileName, tabName, exerciseCount) {
    const W = 1400;
    const H = 78;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    drawRoundedRect(ctx, 0, 0, W, H, 14);
    ctx.fillStyle = '#ecfdf5';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#a7f3d0';
    ctx.stroke();

    drawRoundedRect(ctx, 18, 17, 130, 44, 10);
    ctx.fillStyle = '#059669';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 18px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PROGRAM', 83, 39);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#064e3b';
    ctx.font = '800 25px Inter, sans-serif';
    ctx.fillText(fitText(ctx, `${profileName}   ›   ${tabName}`, 980), 166, 39);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#047857';
    ctx.font = '700 20px Inter, sans-serif';
    ctx.fillText(`${exerciseCount} Hareket`, W - 26, 39);

    return canvas;
}

function createExerciseReportCardCanvas(profileName, tabName, exercise) {
    const W = 1400;
    const H = 740;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const unit = getExerciseDisplayUnit(exercise);
    const records = Array.isArray(exercise.records) ? exercise.records : [];
    const hasRecords = records.length > 0;
    const firstRec = hasRecords ? records[0] : null;
    const latestRec = hasRecords ? records[records.length - 1] : null;
    const best1RMLbs = hasRecords ? Math.max(...records.map(r => r.estimated1RM)) : 0;
    const streak = calculateStreak(records);

    drawRoundedRect(ctx, 2, 2, W - 4, H - 4, 22);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#d4d4d8';
    ctx.stroke();

    drawRoundedRect(ctx, 2, 2, W - 4, 86, 22);
    ctx.fillStyle = '#f4f4f5';
    ctx.fill();
    ctx.fillRect(2, 66, W - 4, 22);
    ctx.beginPath();
    ctx.moveTo(2, 88);
    ctx.lineTo(W - 2, 88);
    ctx.strokeStyle = '#e4e4e7';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#09090b';
    ctx.font = '800 30px Inter, sans-serif';
    ctx.fillText(fitText(ctx, exercise.name, 860), 30, 45);

    const unitBadgeW = 86;
    drawRoundedRect(ctx, W - 28 - unitBadgeW, 23, unitBadgeW, 42, 10);
    ctx.fillStyle = '#059669';
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 18px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(unit.toUpperCase(), W - 28 - unitBadgeW / 2, 44);

    const pathText = fitText(ctx, `${profileName} › ${tabName}`, 360);
    ctx.font = '600 18px Inter, sans-serif';
    const pathW = ctx.measureText(pathText).width + 32;
    drawRoundedRect(ctx, W - 28 - unitBadgeW - 14 - pathW, 23, pathW, 42, 10);
    ctx.fillStyle = '#e4e4e7';
    ctx.fill();
    ctx.fillStyle = '#3f3f46';
    ctx.fillText(pathText, W - 28 - unitBadgeW - 14 - pathW / 2, 44);

    let progressLabel = '—';
    let progressColor = '#18181b';
    if (records.length >= 2) {
        const startVal = formatWeightValue(firstRec.estimated1RM, unit);
        const endVal = formatWeightValue(latestRec.estimated1RM, unit);
        const diff = formatCleanNumber(endVal - startVal, unit === 'kg');
        const pct = startVal > 0 ? Math.round(((endVal - startVal) / startVal) * 1000) / 10 : 0;
        const sign = diff > 0 ? '+' : '';
        progressLabel = `${sign}${diff} ${unit} (${sign}${pct}%)`;
        progressColor = diff > 0 ? '#059669' : (diff < 0 ? '#e11d48' : '#52525b');
    } else if (records.length === 1) {
        progressLabel = 'İlk Kayıt';
        progressColor = '#52525b';
    }

    const kpis = [
        { label: 'EN İYİ TAHMİNİ 1RM', value: hasRecords ? formatWeightWithUnit(best1RMLbs, unit) : '—', color: '#059669' },
        { label: 'SON PERFORMANS', value: hasRecords ? `${formatWeightWithUnit(latestRec.weight, unit)} × ${latestRec.reps} rep` : '—', color: '#09090b' },
        { label: '1RM GELİŞİM FARKI', value: progressLabel, color: progressColor },
        { label: 'TOPLAM SEANS / SERİ', value: `${records.length} seans  (${streak}x seri)`, color: '#4f46e5' }
    ];

    const kpiY = 108;
    const kpiH = 96;
    const kpiGap = 18;
    const kpiW = (W - 60 - kpiGap * 3) / 4;

    kpis.forEach((kpi, idx) => {
        const kx = 30 + idx * (kpiW + kpiGap);
        drawRoundedRect(ctx, kx, kpiY, kpiW, kpiH, 14);
        ctx.fillStyle = '#fafafa';
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#e4e4e7';
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#71717a';
        ctx.font = '700 15px Inter, sans-serif';
        ctx.fillText(kpi.label, kx + 18, kpiY + 18);

        ctx.fillStyle = kpi.color;
        ctx.font = '800 24px Inter, sans-serif';
        ctx.fillText(fitText(ctx, kpi.value, kpiW - 36), kx + 18, kpiY + 48);
    });

    const chartBoxX = 30;
    const chartBoxY = 224;
    const chartBoxW = 870;
    const chartBoxH = 486;

    drawRoundedRect(ctx, chartBoxX, chartBoxY, chartBoxW, chartBoxH, 16);
    ctx.fillStyle = '#fafafa';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#e4e4e7';
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#18181b';
    ctx.font = '700 18px Inter, sans-serif';
    ctx.fillText(`Tahmini 1RM Gelişim Eğrisi (${unit.toUpperCase()})`, chartBoxX + 20, chartBoxY + 16);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#71717a';
    ctx.font = '500 15px Inter, sans-serif';
    ctx.fillText('Formül: W × (1 + 0.0333 × R)', chartBoxX + chartBoxW - 20, chartBoxY + 18);

    if (!hasRecords) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#a1a1aa';
        ctx.font = '600 22px Inter, sans-serif';
        ctx.fillText('Bu hareket için henüz antrenman kaydı girilmemiş.', chartBoxX + chartBoxW / 2, chartBoxY + chartBoxH / 2 + 15);
    } else {
        const tempChartCanvas = document.createElement('canvas');
        tempChartCanvas.width = chartBoxW - 32;
        tempChartCanvas.height = chartBoxH - 64;
        const tempChartCtx = tempChartCanvas.getContext('2d');

        const labels = records.map((r, idx) => `${idx + 1}. (${formatDateShort(r.timestamp)})`);
        const dataPoints = records.map(r => formatWeightValue(r.estimated1RM, unit));

        const valueLabelsPlugin = {
            id: 'pdfPointLabels',
            afterDatasetsDraw(chart) {
                const { ctx: c } = chart;
                const meta = chart.getDatasetMeta(0);
                if (!meta || !meta.data) return;
                c.save();
                c.font = '700 14px Inter, sans-serif';
                c.fillStyle = '#065f46';
                c.textAlign = 'center';
                c.textBaseline = 'bottom';
                const step = meta.data.length > 14 ? Math.ceil(meta.data.length / 10) : 1;
                meta.data.forEach((pt, i) => {
                    if (i % step === 0 || i === meta.data.length - 1) {
                        c.fillText(`${dataPoints[i]}`, pt.x, pt.y - 9);
                    }
                });
                c.restore();
            }
        };

        const minVal = Math.min(...dataPoints);
        const maxVal = Math.max(...dataPoints);
        const pad = Math.max((maxVal - minVal) * 0.22, unit === 'kg' ? 2.5 : 5);

        const offscreenChart = new Chart(tempChartCtx, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [{
                    label: `Tahmini 1RM (${unit})`,
                    data: dataPoints,
                    borderColor: '#059669',
                    backgroundColor: 'rgba(16, 185, 129, 0.14)',
                    borderWidth: 3.5,
                    pointBackgroundColor: '#ffffff',
                    pointBorderColor: '#059669',
                    pointBorderWidth: 3,
                    pointRadius: 5.5,
                    fill: true,
                    tension: 0.25
                }]
            },
            options: {
                responsive: false,
                animation: false,
                devicePixelRatio: 2,
                layout: { padding: { top: 26, right: 18, left: 8, bottom: 4 } },
                plugins: { legend: { display: false }, tooltip: { enabled: false } },
                scales: {
                    x: {
                        grid: { color: '#e4e4e7', drawBorder: false },
                        ticks: { color: '#52525b', font: { family: 'Inter, sans-serif', size: 13, weight: '600' }, maxRotation: 30 }
                    },
                    y: {
                        suggestedMin: Math.max(0, Math.floor(minVal - pad)),
                        suggestedMax: Math.ceil(maxVal + pad),
                        grid: { color: '#e4e4e7', drawBorder: false },
                        ticks: { color: '#52525b', font: { family: 'Inter, sans-serif', size: 13, weight: '600' }, callback: value => `${value} ${unit}` }
                    }
                }
            },
            plugins: [valueLabelsPlugin]
        });

        ctx.drawImage(tempChartCanvas, chartBoxX + 16, chartBoxY + 48, chartBoxW - 32, chartBoxH - 64);
        offscreenChart.destroy();
    }

    const histBoxX = 918;
    const histBoxY = 224;
    const histBoxW = W - 30 - histBoxX;
    const histBoxH = 486;

    drawRoundedRect(ctx, histBoxX, histBoxY, histBoxW, histBoxH, 16);
    ctx.fillStyle = '#fafafa';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#e4e4e7';
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#18181b';
    ctx.font = '700 18px Inter, sans-serif';
    ctx.fillText('Son Kayıtlar', histBoxX + 20, histBoxY + 16);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#71717a';
    ctx.font = '600 14px Inter, sans-serif';
    ctx.fillText(`${records.length} kayıt`, histBoxX + histBoxW - 20, histBoxY + 19);

    if (hasRecords) {
        const recent = [...records].reverse();
        let currentRowY = histBoxY + 52;
        const maxBottomY = histBoxY + histBoxH - 12;

        for (let idx = 0; idx < recent.length; idx++) {
            const rec = recent[idx];
            const hasNote = rec.note && rec.note.trim().length > 0;
            const rowH = hasNote ? 64 : 44;

            if (currentRowY + rowH > maxBottomY) break;

            drawRoundedRect(ctx, histBoxX + 14, currentRowY, histBoxW - 28, rowH, 10);
            ctx.fillStyle = idx === 0 ? '#ecfdf5' : '#ffffff';
            ctx.fill();
            ctx.lineWidth = 1;
            ctx.strokeStyle = idx === 0 ? '#a7f3d0' : '#e4e4e7';
            ctx.stroke();

            const topLineY = currentRowY + 21;

            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#71717a';
            ctx.font = '600 14px Inter, sans-serif';
            ctx.fillText(formatDateShort(rec.timestamp), histBoxX + 26, topLineY);

            ctx.fillStyle = '#18181b';
            ctx.font = '700 16px Inter, sans-serif';
            ctx.fillText(fitText(ctx, `${formatWeightWithUnit(rec.weight, unit)} × ${rec.reps}`, 195), histBoxX + 104, topLineY);

            ctx.textAlign = 'right';
            ctx.fillStyle = '#059669';
            ctx.font = '800 15px Inter, sans-serif';
            ctx.fillText(`1RM: ${formatWeightValue(rec.estimated1RM, unit)}`, histBoxX + histBoxW - 26, topLineY);

            if (hasNote) {
                ctx.textAlign = 'left';
                ctx.fillStyle = '#b45309';
                ctx.font = '600 13px Inter, sans-serif';
                ctx.fillText(fitText(ctx, `Not: ${rec.note.trim()}`, histBoxW - 52), histBoxX + 26, currentRowY + 46);
            }

            currentRowY += rowH + 7;
        }
    }

    return canvas;
}

async function exportChartsPDF() {
    if (isExportingPdf) return;

    if (!window.jspdf || !window.jspdf.jsPDF) {
        showToast('PDF kütüphanesi yüklenemedi. İnternet bağlantınızı kontrol edip tekrar deneyin.', 'error');
        return;
    }

    let totalTabs = 0;
    let totalExercises = 0;
    (appState.profiles || []).forEach(p => {
        const tabs = p.tabs || [];
        totalTabs += tabs.length;
        tabs.forEach(t => {
            totalExercises += (t.exercises || []).length;
        });
    });

    if (totalExercises === 0) {
        showToast('PDF raporu için en az bir egzersiz eklemelisiniz.', 'error');
        return;
    }

    isExportingPdf = true;
    const pdfBtn = document.getElementById('exportPdfBtn');
    if (pdfBtn) pdfBtn.classList.add('opacity-50', 'pointer-events-none');
    showToast(`PDF raporu hazırlanıyor (${totalExercises} hareket)...`);

    try {
        await new Promise(resolve => setTimeout(resolve, 60));

        const { jsPDF } = window.jspdf;
        const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });

        const pageW = 210;
        const pageH = 297;
        const marginX = 10;
        const usableW = pageW - marginX * 2;
        const marginTop = 10;
        const marginBottom = 13;
        let cursorY = marginTop;

        const headerCanvas = createReportHeaderCanvas({
            profileCount: appState.profiles.length,
            tabCount: totalTabs,
            exerciseCount: totalExercises
        });
        const headerH = usableW * (headerCanvas.height / headerCanvas.width);
        doc.addImage(headerCanvas.toDataURL('image/png'), 'PNG', marginX, cursorY, usableW, headerH, undefined, 'FAST');
        cursorY += headerH + 5;

        const cardHeightMm = usableW * (740 / 1400);
        const sectionHeightMm = usableW * (78 / 1400);

        for (const prof of appState.profiles) {
            for (const tab of (prof.tabs || [])) {
                const exercises = tab.exercises || [];
                if (exercises.length === 0) continue;

                if (cursorY + sectionHeightMm + 3 + cardHeightMm > pageH - marginBottom) {
                    doc.addPage();
                    cursorY = marginTop;
                }

                const sectionCanvas = createSectionBannerCanvas(prof.name, tab.name, exercises.length);
                doc.addImage(sectionCanvas.toDataURL('image/png'), 'PNG', marginX, cursorY, usableW, sectionHeightMm, undefined, 'FAST');
                cursorY += sectionHeightMm + 3.5;

                for (const ex of exercises) {
                    if (cursorY + cardHeightMm > pageH - marginBottom) {
                        doc.addPage();
                        cursorY = marginTop;
                    }

                    const cardCanvas = createExerciseReportCardCanvas(prof.name, tab.name, ex);
                    doc.addImage(cardCanvas.toDataURL('image/png'), 'PNG', marginX, cursorY, usableW, cardHeightMm, undefined, 'FAST');
                    cursorY += cardHeightMm + 4.5;

                    await new Promise(resolve => setTimeout(resolve, 10));
                }
            }
        }

        const totalPages = doc.getNumberOfPages();
        for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
            doc.setPage(pageNum);
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.5);
            doc.setTextColor(130, 130, 140);
            doc.text(`Performans Takip  •  Sayfa ${pageNum} / ${totalPages}`, pageW / 2, pageH - 5.5, { align: 'center' });
        }

        const dateStr = new Date().toISOString().slice(0, 10);
        doc.save(`performans-grafik-raporu-${dateStr}.pdf`);
        showToast('PDF grafik raporu indirildi!');
    } catch (err) {
        console.error('PDF oluşturma hatası:', err);
        showToast('PDF oluşturulurken bir hata oluştu!', 'error');
    } finally {
        isExportingPdf = false;
        if (pdfBtn) pdfBtn.classList.remove('opacity-50', 'pointer-events-none');
    }
}

// =========================================================================
// BULUT YEDEKLEME & LEADERBOARD YARDIMCILARI
// =========================================================================
function getOrCreateCloudUserId() {
    let uid = localStorage.getItem(CLOUD_USER_ID_KEY);
    if (!uid) {
        uid = generateId('usr');
        localStorage.setItem(CLOUD_USER_ID_KEY, uid);
    }
    return uid;
}

function countWorkoutStatsForCloud() {
    let totalSets = 0;
    let totalExercises = 0;

    (appState.profiles || []).forEach(prof => {
        (prof.tabs || []).forEach(tab => {
            (tab.exercises || []).forEach(ex => {
                totalExercises += 1;
                totalSets += (ex.records || []).length;
            });
        });
    });

    const streakSummary = typeof computeWeeklyStreakSummary === 'function'
        ? computeWeeklyStreakSummary('all')
        : { currentStreak: 0 };

    return {
        totalSets,
        totalExercises,
        weeklyStreak: streakSummary.currentStreak || 0
    };
}

async function backupToCloud() {
    if (!CLOUD_BACKUP_URL || CLOUD_BACKUP_URL.startsWith('BURAYA_')) {
        showToast('Önce app.js içindeki CLOUD_BACKUP_URL adresini tanımlayın.', 'error');
        return;
    }

    let userName = (localStorage.getItem(CLOUD_USER_NAME_KEY) || '').trim();
    if (!userName) {
        const entered = prompt('Bulut yedeğinde görünmesi için adını veya takma adını yaz:');
        if (!entered || !entered.trim()) {
            showToast('İsim girilmediği için bulut yedeği iptal edildi.', 'error');
            return;
        }
        userName = entered.trim();
        localStorage.setItem(CLOUD_USER_NAME_KEY, userName);
    }

    const btn = document.getElementById('cloudBackupBtn');
    if (btn) btn.classList.add('opacity-50', 'pointer-events-none');
    showToast('Buluta yedekleniyor...');

    try {
        const stats = countWorkoutStatsForCloud();
        const payload = {
            userId: getOrCreateCloudUserId(),
            userName,
            totalSets: stats.totalSets,
            totalExercises: stats.totalExercises,
            weeklyStreak: stats.weeklyStreak,
            state: appState
        };

        await fetch(CLOUD_BACKUP_URL, {
            method: 'POST',
            mode: 'no-cors',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload)
        });

        showToast(`Buluta yedeklendi (${userName})!`);
    } catch (err) {
        console.error('Bulut yedekleme hatası:', err);
        showToast('Buluta yedeklenirken hata oluştu!', 'error');
    } finally {
        if (btn) btn.classList.remove('opacity-50', 'pointer-events-none');
    }
}

function getLeaderboardDeviceId() {
    let id = localStorage.getItem(LEADERBOARD_DEVICE_ID_KEY);
    if (!id) {
        id = generateId('dev');
        localStorage.setItem(LEADERBOARD_DEVICE_ID_KEY, id);
    }
    return id;
}

function getLeaderboardNickname(promptIfMissing = false) {
    let nick = (localStorage.getItem(LEADERBOARD_NICK_KEY) || '').trim();
    if (!nick && promptIfMissing) {
        const entered = prompt('Sıralamada görünecek adını veya takma adını yaz:');
        if (entered && entered.trim()) {
            nick = entered.trim().slice(0, 24);
            localStorage.setItem(LEADERBOARD_NICK_KEY, nick);
        }
    }
    return nick;
}

async function syncMyStreakToLeaderboard(allowPrompt = false) {
    if (!LEADERBOARD_API_URL || !appState) return false;
    const nick = getLeaderboardNickname(allowPrompt);
    if (!nick) return false;

    const score = computeLastMonthWeeklyStreakScore(appState, 'all');
    const payload = {
        deviceId: getLeaderboardDeviceId(),
        nickname: nick,
        streakWeeks: score.streakWeeks,
        activeDaysLast30Days: score.activeDaysLast30Days,
        totalSetsLast30Days: score.totalSetsLast30Days,
        updatedAt: new Date().toISOString()
    };

    try {
        await fetch(LEADERBOARD_API_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        return true;
    } catch (err) {
        console.warn('Leaderboard gönderimi başarısız:', err);
        return false;
    }
}

async function fetchLeaderboardEntries() {
    const myScore = computeLastMonthWeeklyStreakScore(appState, 'all');
    const myNick = getLeaderboardNickname(false) || 'Sen';
    const myId = getLeaderboardDeviceId();

    const fallbackList = [{
        deviceId: myId,
        nickname: myNick,
        ...myScore,
        isMe: true
    }];

    if (!LEADERBOARD_API_URL) return fallbackList;

    try {
        const res = await fetch(LEADERBOARD_API_URL, { method: 'GET' });
        if (!res.ok) return fallbackList;
        const data = await res.json();
        const remoteRows = Array.isArray(data.entries) ? data.entries : (Array.isArray(data) ? data : []);

        const mapById = new Map();
        remoteRows.forEach(row => {
            if (!row || !row.deviceId) return;
            mapById.set(String(row.deviceId), {
                deviceId: String(row.deviceId),
                nickname: String(row.nickname || 'Oyuncu').slice(0, 24),
                streakWeeks: Number(row.streakWeeks) || 0,
                activeDaysLast30Days: Number(row.activeDaysLast30Days) || 0,
                totalSetsLast30Days: Number(row.totalSetsLast30Days) || 0,
                isMe: String(row.deviceId) === myId
            });
        });

        mapById.set(myId, {
            deviceId: myId,
            nickname: myNick,
            ...myScore,
            isMe: true
        });

        return Array.from(mapById.values()).sort((a, b) => {
            if (b.streakWeeks !== a.streakWeeks) return b.streakWeeks - a.streakWeeks;
            if (b.activeDaysLast30Days !== a.activeDaysLast30Days) return b.activeDaysLast30Days - a.activeDaysLast30Days;
            return b.totalSetsLast30Days - a.totalSetsLast30Days;
        });
    } catch (err) {
        console.warn('Leaderboard okunamadı:', err);
        return fallbackList;
    }
}

// =========================================================================
// MODAL VE BİLDİRİM (TOAST) YÖNETİMİ
// =========================================================================
function openModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('hidden');
    el.classList.add('flex');
}

function closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.add('hidden');
    el.classList.remove('flex');
}

function openConfirmModal(title, message, onConfirm) {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMessage').textContent = message;
    const btn = document.getElementById('confirmActionBtn');
    btn.onclick = () => {
        closeModal('confirmModal');
        onConfirm();
    };
    openModal('confirmModal');
}

function showToast(message, type = 'success') {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const toast = document.createElement('div');
    const bgClass = type === 'error'
        ? 'bg-rose-600 text-white border-rose-500'
        : 'bg-zinc-800 text-emerald-400 border-emerald-500/40';

    toast.className = `px-4 py-2.5 rounded-2xl border shadow-xl text-xs sm:text-sm font-semibold flex items-center gap-2 animate-slide-up ${bgClass}`;
    toast.innerHTML = `
        <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="${type === 'error' ? 'M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' : 'M5 13l4 4L19 7'}"/>
        </svg>
        <span>${escapeHTML(message)}</span>
    `;

    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(8px)';
        toast.style.transition = 'all 0.25s ease';
        setTimeout(() => toast.remove(), 250);
    }, 2600);
}

window.addEventListener('click', (e) => {
    const modals = ['quickEditModal', 'chartModal', 'addExerciseModal', 'newProfileModal', 'tabActionModal', 'confirmModal'];
    modals.forEach(id => {
        const el = document.getElementById(id);
        if (e.target === el) closeModal(id);
    });
});

window.addEventListener('DOMContentLoaded', () => {
    loadState();
    renderApp();
});
