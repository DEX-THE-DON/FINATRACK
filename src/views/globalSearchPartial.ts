import { safeJsonForScript } from '../utils/security';

export interface GlobalSearchItem {
  title: string;
  subtitle: string;
  icon: string;
  hub: '/' | '/rider' | '/trader' | '/salaried';
  hash: string;
  keywords: string;
  category: string;
}

export interface GlobalSearchModalOptions {
  currentHub: '/' | '/rider' | '/trader' | '/salaried';
  accounts?: any[];
  debts?: any[];
  goals?: any[];
  bills?: any[];
}

const STATIC_SEARCH_ITEMS: GlobalSearchItem[] = [
  // Top-priority Accounts & Finance Hub sections
  { title: 'Accounts & Wallets', subtitle: 'Balances, M-Pesa, Bank, Cash, Transfers & SMS Reconcile', icon: '🏦', hub: '/', hash: '#accounts-card', keywords: 'accounts wallets balance mpesa bank cash transfer add account reconcile', category: 'Finance' },
  { title: 'PIN & Fingerprint Lock', subtitle: 'Set 4-digit Quick PIN or enable 1-touch Fingerprint / Face unlock', icon: '🔐', hub: '/', hash: '#open-pin-modal', keywords: 'pin fingerprint biometric face unlock lock security password webauthn', category: 'Security' },
  { title: 'Loans & Debts Tracker', subtitle: 'Borrowed loans, lent money, due dates & repayments', icon: '💳', hub: '/', hash: '#debts-card', keywords: 'loans debts borrow fuliza hustler tala repay lend owed danger zone', category: 'Finance' },
  { title: 'Monthly Recurring Bills', subtitle: 'Rent, KPLC, WiFi, standing orders & .ics alarms', icon: '🔁', hub: '/', hash: '#recurring-bills-card', keywords: 'bills rent kplc wifi internet water standing orders recurring alarms ics', category: 'Finance' },
  { title: 'M-Pesa & Bank SMS Parser', subtitle: 'Batch paste SMS, camera scan & duplicate protection', icon: '📲', hub: '/', hash: '#mpesa-card', keywords: 'mpesa m-pesa sms parser paste bank equity kcb coop import', category: 'Finance' },
  { title: 'Smart Autopilot & Quick Entry', subtitle: '1-line shorthand entry, transfers, undo & AI insights', icon: '⚡', hub: '/', hash: '#smart-autopilot-hub', keywords: 'smart entry quick add shorthand autopilot insights undo command', category: 'Finance' },
  { title: 'Savings Goals & Malindi', subtitle: 'Goal trackers, linked vaults & sub-splits', icon: '🎯', hub: '/', hash: '#goals-card', keywords: 'goals savings target malindi vault lock progress', category: 'Finance' },
  { title: 'MMF Yield & Investments', subtitle: 'Ziidi, Britam, daily interest & compounding calculator', icon: '📈', hub: '/', hash: '#mmf-card', keywords: 'mmf ziidi britam interest yield investment compounding apy', category: 'Finance' },
  { title: 'SACCO Forecaster', subtitle: 'Annual dividend projection & monthly savings growth', icon: '🏛️', hub: '/', hash: '#sacco-card', keywords: 'sacco dividend share deposit forecast stima', category: 'Finance' },
  { title: 'Pay Yourself First Waterfall', subtitle: 'Auto-split ratios across MMF, Savings, Goals & Bills', icon: '👑', hub: '/', hash: '#waterfall-card', keywords: 'waterfall split ratio allocate pay yourself first rules', category: 'Finance' },
  { title: 'Income & Expense Targets', subtitle: 'Daily, weekly & monthly pace checkers & budgets', icon: '📊', hub: '/', hash: '#targets-card', keywords: 'targets budget pace income expense weekly monthly limit', category: 'Finance' },
  { title: 'Transactions & Daily Logger', subtitle: 'Add transactions, filter history & search ledger', icon: '🧾', hub: '/', hash: '#tx-card', keywords: 'transactions ledger history filter expense income daily logger', category: 'Finance' },
  { title: 'Upcoming Deadlines Timeline', subtitle: 'Live countdowns for loans, bills & permits', icon: '🗓️', hub: '/', hash: '#timeline-card', keywords: 'upcoming timeline deadlines countdown urgent due dates', category: 'Finance' },
  { title: 'Runway & Financial Health Score', subtitle: 'Emergency fund months & overall health grade', icon: '🛡️', hub: '/', hash: '#runway-score-card', keywords: 'runway emergency fund health score grade shield', category: 'Finance' },
  { title: 'Expense Breakdown', subtitle: 'Category spending percentages & comparison', icon: '🥧', hub: '/', hash: '#expense-breakdown-card', keywords: 'expense breakdown categories spending chart', category: 'Finance' },
  { title: 'Weekly Scorecard', subtitle: 'Weekly inflow, outflow & best earning day', icon: '📋', hub: '/', hash: '#weekly-scorecard-card', keywords: 'weekly scorecard summary inflow outflow', category: 'Finance' },
  { title: 'KRA 3% Turnover Tax (TOT)', subtitle: 'Estimated monthly & quarterly tax reserve', icon: '🇰🇪', hub: '/', hash: '#turnover-tax-card', keywords: 'tax kra tot turnover quarterly monthly', category: 'Finance' },

  // Rider Fleet Hub sections
  { title: 'Morning Mystery Card & Phone Alarms', subtitle: 'Flip daily quest, swap offer, streak & alarm times', icon: '🎴', hub: '/rider', hash: '#morning-quest-card', keywords: 'mystery card quest flip morning alarm reminder snooze streak chest', category: 'Rider' },
  { title: 'Live On-Road Shift & Screenshot Scan', subtitle: 'Tap counter, pace/ETA & temporary OCR earnings scan', icon: '🛵', hub: '/rider', hash: '#live-shift-card', keywords: 'live shift scan screenshot photo camera ocr remaining uber bolt glovo', category: 'Rider' },
  { title: 'Smart Holding Pot & Closeout', subtitle: 'Ring-fenced cash, Ziidi parking & M-Pesa checklist', icon: '📦', hub: '/rider', hash: '#sunday-batch-card', keywords: 'holding pot ring fenced closeout checklist disburse sunday parking', category: 'Rider' },
  { title: 'Best Hours, Fuel Drift & Hustle Scorecard', subtitle: 'Peak earning windows, KES/km drift alert & share card', icon: '🧠', hub: '/rider', hash: '#rider-road-intelligence-card', keywords: 'best hours best days fuel drift bike health scorecard whatsapp share', category: 'Rider' },
  { title: 'Log Completed Shift', subtitle: 'Record gross, fuel, food, airtime, km & stints', icon: '⏱️', hub: '/rider', hash: '#shift-log-card', keywords: 'log shift record completed earnings stints', category: 'Rider' },
  { title: 'Odometer & Bike Maintenance', subtitle: 'Service countdown, oil/tyre logs & km tracker', icon: '🔧', hub: '/rider', hash: '#maint-card', keywords: 'odometer maintenance service oil tyre chain brake mechanic', category: 'Rider' },
  { title: 'Platform Commission Tracker', subtitle: 'Uber/Bolt cash lockout buffer & remittances', icon: '⚠️', hub: '/rider', hash: '#platform-remittance-card', keywords: 'commission uber bolt lockout remit platform owed', category: 'Rider' },
  { title: 'Bike Lease / Kodi Financing', subtitle: 'Hire-purchase progress & daily owner remittance', icon: '🏍️', hub: '/rider', hash: '#remittance-card', keywords: 'lease kodi mkopa financing bike loan installment', category: 'Rider' },
  { title: 'Compliance & Glovebox Permits', subtitle: 'Insurance, license, inspection & document scans', icon: '📋', hub: '/rider', hash: '#compliance-card', keywords: 'compliance permit insurance license inspection ntsa glovebox', category: 'Rider' },
  { title: 'Platform Yield & Station Leaderboard', subtitle: 'Compare KES/hr & KES/km across apps & fuel stations', icon: '📱', hub: '/rider', hash: '#platform-and-station-intelligence-card', keywords: 'platform yield breakdown uber bolt little glovo station fuel rubis total', category: 'Rider' },
  { title: 'Shift History', subtitle: 'View & manage all past rider shifts', icon: '📜', hub: '/rider', hash: '#shift-history-card', keywords: 'shift history past logs table delete', category: 'Rider' },

  // Trader Hub sections
  { title: 'Soko Mystery Sales Card', subtitle: 'Daily stall target flip & reroll deck', icon: '🎴', hub: '/trader', hash: '#trader-mystery-quest-card', keywords: 'trader soko mystery sales card target stall', category: 'Trader' },
  { title: 'Daily Soko Closeout & Receipt Scan', subtitle: 'Gross sales, restock fund, spoilage & temporary scan', icon: '🥬', hub: '/trader', hash: '#closeout-card', keywords: 'trader closeout soko marikiti restock receipt scan profit', category: 'Trader' },
  { title: 'Daftari Customer Credits', subtitle: 'Track unpaid customer balances & collections', icon: '📒', hub: '/trader', hash: '#daftari-card', keywords: 'daftari credit customer debt trader owed', category: 'Trader' },

  // Salaried Hub sections
  { title: 'Payday Waterfall Ritual', subtitle: 'Salary split, next payday countdown & .ics alarms', icon: '💼', hub: '/salaried', hash: '#payday-card', keywords: 'salaried payday salary split waterfall alarms ics', category: 'Salaried' },
  { title: 'Kenyan Payslip Calculator', subtitle: 'NSSF, SHIF, Housing Levy, PAYE & net take-home', icon: '🧮', hub: '/salaried', hash: '#payslip-calculator-card', keywords: 'payslip nssf shif housing levy paye tax gross net', category: 'Salaried' },
  { title: 'Salaried Loans & Money Credited', subtitle: 'SACCO checkoffs, advances, HELB & lent money', icon: '💳', hub: '/salaried', hash: '#salaried-loans-card', keywords: 'salaried loans sacco checkoff helb advance credited lent', category: 'Salaried' },
];

const QUICK_CHIPS = [
  { label: '🏦 Accounts', hub: '/', hash: '#accounts-card' },
  { label: '💳 Loans', hub: '/', hash: '#debts-card' },
  { label: '🔁 Bills', hub: '/', hash: '#recurring-bills-card' },
  { label: '📲 M-Pesa', hub: '/', hash: '#mpesa-card' },
  { label: '🎯 Goals', hub: '/', hash: '#goals-card' },
  { label: '🎴 Mystery Card', hub: '/rider', hash: '#morning-quest-card' },
  { label: '🛵 Live Shift', hub: '/rider', hash: '#live-shift-card' },
  { label: '📦 Holding Pot', hub: '/rider', hash: '#sunday-batch-card' },
];

export function renderGlobalSearchButton(): string {
  return `<button type="button" id="global-search-trigger-btn" onclick="openGlobalSearch()" class="px-2 sm:px-2.5 py-1.5 rounded-xl bg-gray-100 dark:bg-gray-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/60 border border-gray-200 dark:border-gray-700 hover:border-emerald-300 dark:hover:border-emerald-700 text-gray-700 dark:text-gray-200 text-xs font-extrabold transition active:scale-95 flex items-center gap-1.5 shadow-2xs shrink-0" title="Quick Search &amp; Jump (Ctrl+K or /)">
                    <span>🔍</span>
                    <span class="hidden sm:inline">Search</span>
                    <kbd class="hidden xl:inline px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 text-[9px] font-mono text-gray-500 dark:text-slate-400">Ctrl K</kbd>
                </button>`;
}

export function renderGlobalSearchModal(opts: GlobalSearchModalOptions): string {
  const { currentHub, accounts = [], debts = [], goals = [], bills = [] } = opts;
  const items: GlobalSearchItem[] = [...STATIC_SEARCH_ITEMS];

  // Dynamic user records (accounts, debts, goals, bills)
  for (const a of (Array.isArray(accounts) ? accounts : []).slice(0, 25)) {
    const name = String(a?.name || '').trim();
    if (!name) continue;
    const type = String(a?.account_type || 'Wallet');
    const bal = Number(a?.balance || 0);
    items.push({
      title: name,
      subtitle: `${type} • Bal: Ksh ${Math.round(bal).toLocaleString()}`,
      icon: type === 'BANK' ? '🏛️' : type === 'MMF' || type === 'SAVINGS' ? '📈' : '💳',
      hub: '/',
      hash: '#accounts-card',
      keywords: `account wallet ${name} ${type}`,
      category: 'Your Account',
    });
  }

  for (const d of (Array.isArray(debts) ? debts : []).slice(0, 20)) {
    const name = String(d?.person_name || d?.name || '').trim();
    if (!name) continue;
    const rem = Math.max(0, Number(d?.remaining ?? (Number(d?.total_amount || 0) - Number(d?.paid_amount || 0))));
    const isSal = currentHub === '/salaried';
    items.push({
      title: name,
      subtitle: `Loan • Remaining: Ksh ${Math.round(rem).toLocaleString()}`,
      icon: '💳',
      hub: isSal ? '/salaried' : '/',
      hash: isSal ? '#salaried-loans-card' : '#debts-card',
      keywords: `loan debt ${name}`,
      category: 'Your Loan',
    });
  }

  for (const g of (Array.isArray(goals) ? goals : []).slice(0, 20)) {
    const name = String(g?.name || '').trim();
    if (!name) continue;
    items.push({
      title: name,
      subtitle: `Goal • Target: Ksh ${Math.round(Number(g?.target_amount || 0)).toLocaleString()}`,
      icon: '🎯',
      hub: '/',
      hash: '#goals-card',
      keywords: `goal saving ${name}`,
      category: 'Your Goal',
    });
  }

  for (const b of (Array.isArray(bills) ? bills : []).slice(0, 20)) {
    const name = String(b?.name || '').trim();
    if (!name) continue;
    items.push({
      title: name,
      subtitle: `Recurring Bill • Ksh ${Math.round(Number(b?.amount || 0)).toLocaleString()} (Day ${Number(b?.due_day || 1)})`,
      icon: String(b?.icon || '🔁'),
      hub: '/',
      hash: '#recurring-bills-card',
      keywords: `bill recurring ${name}`,
      category: 'Your Bill',
    });
  }

  return `
    <!-- 🔍 Global Search & Quick-Jump Spotlight Modal (Ctrl+K or /) -->
    <div id="global-search-modal" class="hidden fixed inset-0 z-[95] bg-slate-950/75 backdrop-blur-sm flex items-start justify-center p-3 sm:p-6 pt-12 sm:pt-20" onclick="if (event.target === this) closeGlobalSearch()">
        <div class="w-full max-w-xl rounded-3xl bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 shadow-2xl overflow-hidden text-gray-900 dark:text-slate-100">
            <div class="p-3.5 sm:p-4 border-b border-gray-100 dark:border-slate-800 flex items-center gap-2.5">
                <span class="text-lg shrink-0">🔍</span>
                <input
                    id="global-search-input"
                    type="text"
                    autocomplete="off"
                    placeholder="Jump to Accounts, Loans, Bills, M-Pesa, Odometer, Shift..."
                    class="flex-1 bg-transparent text-sm font-bold text-gray-900 dark:text-white placeholder-gray-400 dark:placeholder-slate-400 focus:outline-none"
                >
                <button type="button" onclick="closeGlobalSearch()" class="px-2 py-1 rounded-lg bg-gray-100 dark:bg-slate-800 text-[11px] font-bold text-gray-600 dark:text-slate-300 hover:bg-gray-200 dark:hover:bg-slate-700 shrink-0">
                    ESC
                </button>
            </div>

            <div class="px-3.5 sm:px-4 py-2.5 bg-gray-50 dark:bg-slate-950/70 border-b border-gray-100 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                ${QUICK_CHIPS.map((ch) => `<button type="button" onclick="jumpToSearchTarget('${ch.hub}', '${ch.hash}')" class="px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-emerald-950/70 border border-gray-200 dark:border-slate-700 text-[11px] font-extrabold text-gray-700 dark:text-slate-200 whitespace-nowrap shrink-0 transition active:scale-95">${ch.label}</button>`).join('')}
            </div>

            <div id="global-search-results" class="max-h-[58vh] overflow-y-auto divide-y divide-gray-100 dark:divide-slate-800/80"></div>

            <div class="px-4 py-2 bg-gray-50 dark:bg-slate-950/80 border-t border-gray-100 dark:border-slate-800 flex items-center justify-between text-[10px] text-gray-500 dark:text-slate-400 font-semibold">
                <span>↑↓ Navigate • Enter to jump</span>
                <span>Shortcut: Ctrl+K or /</span>
            </div>
        </div>
    </div>
    <script>
        (function() {
            var SEARCH_INDEX = ${safeJsonForScript(items)};
            var CURRENT_HUB = ${safeJsonForScript(currentHub)};
            var activeIdx = 0;
            var filteredItems = [];

            function highlightAndScroll(hash) {
                if (!hash || hash.charAt(0) !== '#') return false;
                var target = document.getElementById(hash.slice(1));
                if (!target) return false;
                try { target.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) {}
                target.classList.add('ring-2', 'ring-emerald-400', 'ring-offset-2');
                setTimeout(function() {
                    target.classList.remove('ring-2', 'ring-emerald-400', 'ring-offset-2');
                }, 1600);
                return true;
            }

            function jumpToSearchTarget(hub, hash) {
                closeGlobalSearch();
                if (hash === '#open-pin-modal') {
                    if (typeof window.openAppPinModal === 'function') { window.openAppPinModal(); return; }
                    if (typeof window.openRiderPinModal === 'function') { window.openRiderPinModal(); return; }
                    window.location.href = '/#open-pin-modal';
                    return;
                }
                if (hub === CURRENT_HUB) {
                    if (!highlightAndScroll(hash)) {
                        window.location.hash = hash;
                    }
                    return;
                }
                window.location.href = String(hub || '/') + String(hash || '');
            }

            function renderResults(query) {
                var box = document.getElementById('global-search-results');
                if (!box) return;
                while (box.firstChild) box.removeChild(box.firstChild);

                var q = String(query || '').toLowerCase().trim();
                var terms = q ? q.split(/\\s+/).filter(Boolean) : [];
                filteredItems = SEARCH_INDEX.filter(function(item) {
                    if (terms.length === 0) return true;
                    var hay = (item.title + ' ' + item.subtitle + ' ' + item.keywords + ' ' + item.category).toLowerCase();
                    return terms.every(function(t) { return hay.indexOf(t) !== -1; });
                }).slice(0, 18);

                if (activeIdx >= filteredItems.length) activeIdx = 0;
                if (activeIdx < 0) activeIdx = 0;

                if (filteredItems.length === 0) {
                    var empty = document.createElement('div');
                    empty.className = 'p-6 text-center text-xs text-gray-500 dark:text-slate-400 font-semibold';
                    empty.textContent = 'No matching section, account, loan, or bill found.';
                    box.appendChild(empty);
                    return;
                }

                filteredItems.forEach(function(item, idx) {
                    var btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'w-full px-4 py-3 text-left flex items-center justify-between gap-3 transition ' +
                        (idx === activeIdx ? 'bg-emerald-50 dark:bg-emerald-950/60' : 'hover:bg-gray-50 dark:hover:bg-slate-800/70');
                    btn.onclick = function() { jumpToSearchTarget(item.hub, item.hash); };

                    var left = document.createElement('div');
                    left.className = 'flex items-center gap-3 min-w-0';

                    var ic = document.createElement('span');
                    ic.className = 'text-xl shrink-0';
                    ic.textContent = item.icon || '🔎';
                    left.appendChild(ic);

                    var textWrap = document.createElement('div');
                    textWrap.className = 'min-w-0';
                    var titleEl = document.createElement('p');
                    titleEl.className = 'text-xs sm:text-sm font-extrabold text-gray-900 dark:text-white truncate';
                    titleEl.textContent = item.title;
                    textWrap.appendChild(titleEl);
                    var subEl = document.createElement('p');
                    subEl.className = 'text-[11px] text-gray-500 dark:text-slate-400 truncate';
                    subEl.textContent = item.subtitle;
                    textWrap.appendChild(subEl);
                    left.appendChild(textWrap);

                    btn.appendChild(left);

                    var badge = document.createElement('span');
                    badge.className = 'px-2 py-0.5 rounded-lg text-[10px] font-bold bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300 shrink-0';
                    badge.textContent = item.hub === CURRENT_HUB ? item.category : (item.category + ' ↗');
                    btn.appendChild(badge);

                    box.appendChild(btn);
                });
            }

            function openGlobalSearch() {
                var modal = document.getElementById('global-search-modal');
                var inp = document.getElementById('global-search-input');
                if (!modal) return;
                activeIdx = 0;
                modal.classList.remove('hidden');
                if (inp) {
                    inp.value = '';
                    renderResults('');
                    setTimeout(function() { inp.focus(); }, 40);
                } else {
                    renderResults('');
                }
            }

            function closeGlobalSearch() {
                var modal = document.getElementById('global-search-modal');
                if (modal) modal.classList.add('hidden');
            }

            document.addEventListener('DOMContentLoaded', function() {
                var inp = document.getElementById('global-search-input');
                if (inp) {
                    inp.addEventListener('input', function() {
                        activeIdx = 0;
                        renderResults(inp.value);
                    });
                    inp.addEventListener('keydown', function(ev) {
                        if (ev.key === 'ArrowDown') {
                            ev.preventDefault();
                            if (filteredItems.length > 0) activeIdx = (activeIdx + 1) % filteredItems.length;
                            renderResults(inp.value);
                        } else if (ev.key === 'ArrowUp') {
                            ev.preventDefault();
                            if (filteredItems.length > 0) activeIdx = (activeIdx - 1 + filteredItems.length) % filteredItems.length;
                            renderResults(inp.value);
                        } else if (ev.key === 'Enter' && filteredItems[activeIdx]) {
                            ev.preventDefault();
                            jumpToSearchTarget(filteredItems[activeIdx].hub, filteredItems[activeIdx].hash);
                        }
                    });
                }
            });

            document.addEventListener('keydown', function(ev) {
                var modal = document.getElementById('global-search-modal');
                if ((ev.ctrlKey || ev.metaKey) && String(ev.key || '').toLowerCase() === 'k') {
                    ev.preventDefault();
                    if (modal && !modal.classList.contains('hidden')) closeGlobalSearch();
                    else openGlobalSearch();
                    return;
                }
                if (ev.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
                    closeGlobalSearch();
                    return;
                }
                var tag = ev.target && ev.target.tagName ? String(ev.target.tagName).toUpperCase() : '';
                if (ev.key === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !(ev.target && ev.target.isContentEditable)) {
                    ev.preventDefault();
                    openGlobalSearch();
                }
            });

            window.openGlobalSearch = openGlobalSearch;
            window.closeGlobalSearch = closeGlobalSearch;
            window.jumpToSearchTarget = jumpToSearchTarget;
        })();
    </script>`;
}
