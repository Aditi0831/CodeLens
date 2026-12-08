const domains = [
  ['orders', 'rush', 'standard', 'cancelled'],
  ['shipments', 'express', 'ground', 'returned'],
  ['tickets', 'urgent', 'normal', 'closed'],
  ['readings', 'warning', 'healthy', 'invalid'],
  ['bookings', 'priority', 'regular', 'expired'],
  ['invoices', 'overdue', 'current', 'void'],
  ['jobs', 'retry', 'ready', 'stopped'],
  ['items', 'featured', 'ordinary', 'archived'],
];

// Each file performs ingestion, aggregation, reconciliation and reporting. Variants
// change records, limits, scoring policies and combinations of independent faults.
export function complexProgram(language, index) {
  const seed = Math.floor(index / 2);
  const faulty = index % 2 === 0;
  const [domain, priority, standard, excluded] = domains[seed % domains.length];
  const count = 8 + (seed % 13);
  const step = 2 + (Math.floor(seed / 13) % 9);
  const limit = 30 + (seed % 71);
  const region = ['north', 'south', 'east', 'west'][Math.floor(seed / 7) % 4];
  const boundary = (seed & 4) !== 0 ? '>=' : '>';
  const mode = Math.floor(seed / 8) % 3;
  const weighted = ['weighted', 'weighted + 1', 'weighted / 2'][mode];
  const guardedCountdown = (seed & 8) !== 0;
  const adjusted = ['adjusted', 'adjusted + 1', 'adjusted / 2'][mode];
  const jsScore = ['row.amount', 'Math.round(row.amount / 2)', 'Math.min(row.amount, minimum)'][mode];
  const pyScore = ['record.amount', 'record.amount + 1', 'record.amount // 2'][mode];
  const rows = Array.from({length: count}, (_, offset) => [
    seed * 23 + offset + 1,
    (offset % 4 === 0 ? priority : offset % 5 === 0 ? excluded : standard),
    (seed + step * offset) % 130,
  ]);
  const features = seed % 7 + 1;
  const lines = [];
  const expected = [];
  const add = (block) => lines.push(...block.trimEnd().split('\n'));
  const choose = (bit, rule, before, after) => {
    if (faulty && (features & bit)) {
      expected.push([rule, lines.length + 1]);
      lines.push(before);
    } else {
      lines.push(after);
    }
  };

  if (language === 'python') {
    add(`from dataclasses import dataclass, field
from datetime import datetime

@dataclass
class Record:
    key: int
    status: str
    amount: int

@dataclass
class Summary:
    region: str
    accepted: int
    withheld: int
    total: int
    details: dict[str, int]
`);
    choose(1, 'PY018', '    created: datetime = datetime.now()', '    created: datetime = field(default_factory=datetime.now)');
    add(`
def read_records():
    entries = [
`);
    for (const [id, status, amount] of rows) add(`        Record(${id}, "${status}", ${amount}),`);
    add(`    ]
    return {entry.key: entry for entry in entries}

def reconcile(records, allowed):
    withheld = []
    accepted = {}
    for key, record in records.items():
        if record.status not in allowed:
            withheld.append(key)
        else:
            accepted[key] = record
    return accepted, withheld

def group(records):
    totals = {}
    for record in records.values():
        current = totals.get(record.status, 0)
        totals[record.status] = current + ${pyScore}
    return totals

def distribution(records):
    bins = [0, 0, 0]
    for record in records.values():
        if record.amount ${boundary} ${limit}:
            bins[2] += 1
        elif record.amount > ${step}:
            bins[1] += 1
        else:
            bins[0] += 1
    return bins

def scaled_reports(rates):
    reports = []
    for rate in rates:
`);
    choose(2, 'PY020', '        reports.append(lambda total: total * rate)', '        reports.append(lambda total, rate=rate: total * rate)');
    add(`    return reports

def audit_totals(grouped, adjustments=None):
    remaining = {**grouped}
    for name, amount in ${features & 4 && faulty ? 'remaining.items()' : 'list(remaining.items())'}:
        if amount < ${limit}:
`);
    // The same statement is valid when the iterator uses a snapshot.
    if (faulty && (features & 4)) expected.push(['PY009', lines.length + 1]);
    add(`            del remaining[name]
    if adjustments:
        for name, amount in adjustments.items():
            remaining[name] = remaining.get(name, 0) + amount
    return remaining

def build_report():
    records = read_records()
    allowed = {"${priority}", "${standard}"}
    accepted, withheld = reconcile(records, allowed)
    grouped = group(accepted)
    audited = audit_totals(grouped, {"${priority}": ${step}})
    rates = [1, 2, ${step}]
    amounts = [render(sum(audited.values())) for render in scaled_reports(rates)]
    return Summary("${region}", len(accepted), len(withheld), sum(amounts), audited)

def render_report(summary):
    output = {"region": summary.region, "total": summary.total}
    for status in sorted(summary.details):
        output[status] = summary.details[status]
    output["distribution"] = distribution(read_records())
    return {"domain": "${domain}", "accepted": summary.accepted, "withheld": summary.withheld, "data": output}

if __name__ == "__main__":
    print(render_report(build_report()))`);
  } else if (language === 'cpp') {
    add(`#include <array>
#include <cstdint>
#include <iostream>
#include <map>
#include <numeric>
#include <string>
#include <vector>

namespace ${domain} {
struct Record {
    long key;
    std::string status;
    int amount;
};

struct Summary {
    std::string region;
    long accepted;
    long withheld;
    long total;
    std::map<std::string, long> details;
    std::array<long, 3> bins;
};

std::vector<Record> read_records() {
    return {
`);
    for (const [id, status, amount] of rows) add(`        {${id}, "${status}", ${amount}},`);
    add(`    };
}

long score(int amount) {
    const auto value = static_cast<long>(amount) + ${step};
`);
    choose(1, 'CPP003', '    return value / (3 - 3);', '    return value / (4 - 3);');
    add(`}

long adjustment() {
    constexpr int position = ${features & 2 && faulty ? 3 : 2};
`);
    if (faulty && (features & 2)) expected.push(['CPP007', lines.length + 1]);
    add(`    return std::array<int, 3>{1, 2, ${limit}}[position];
}

long requested_tiers() {
    long total = 0;
`);
    choose(4, 'CPP004', '    for (unsigned tier = 3; tier >= 0; --tier) {',
      guardedCountdown ? '    for (unsigned tier = 3; tier >= 0; --tier) {' : '    for (unsigned tier = 3; tier > 0; --tier) {');
    add('        total += tier;');
    if (guardedCountdown && !(faulty && (features & 4))) add('        if (tier == 0) break;');
    add(`    }
    return total;
}

Summary build_report(const std::vector<Record>& records) {
    Summary result{"${region}", 0, 0, 0, {}, {}};
    for (const auto& record : records) {
        if (record.status == "${excluded}") {
            ++result.withheld;
            continue;
        }
        ++result.accepted;
        auto weighted = score(record.amount);
        if (record.status == "${priority}") {
            weighted += adjustment();
        }
        if (weighted ${boundary} ${limit}) {
            result.total += ${weighted};
            result.details[record.status] += weighted;
            ++result.bins[2];
        } else if (weighted > ${step}) {
            ++result.bins[1];
        } else {
            ++result.bins[0];
        }
    }
    result.total += requested_tiers();
    return result;
}

void render(const Summary& summary, std::ostream& out) {
    out << summary.region << ':' << summary.total << '\\n';
    for (const auto& entry : summary.details) {
        out << entry.first << ':' << entry.second << '\\n';
    }
    for (auto size : summary.bins) {
        out << size << ' ';
    }
    out << summary.accepted << '/' << summary.withheld << '\\n';
}
}

int main() {
    auto records = ${domain}::read_records();
    auto result = ${domain}::build_report(records);
    ${domain}::render(result, std::cout);
}`);
  } else if (language === 'java') {
    add(`import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

class Report {
    static final String DOMAIN = "${domain}";
    static final String REGION = "${region}";
    static final int THRESHOLD = ${limit};

    static class Record {
        final int key;
        final String status;
        final int amount;
        Record(int key, String status, int amount) {
            this.key = key;
            this.status = status;
            this.amount = amount;
        }
    }

    static List<Record> readRecords() {
        List<Record> records = new ArrayList<>();
`);
    for (const [id, status, amount] of rows) add(`        records.add(new Record(${id}, "${status}", ${amount}));`);
    add(`        return records;
    }

    static boolean accepts(String status) {
`);
    choose(1, 'JAVA001', `        return status == "${priority}";`, `        return "${priority}".equals(status);`);
    add(`    }

    static int score(int amount) {
`);
    choose(2, 'JAVA005', `        return (amount + ${step}) / (3 - 3);`, `        return (amount + ${step}) / (4 - 3);`);
    add(`    }

    static boolean isMissing(double estimate) {
`);
    choose(4, 'JAVA009', '        return estimate == Double.NaN;', '        return Double.isNaN(estimate);');
    add(`    }

    static long[] distribution(List<Record> records) {
        long[] bins = new long[3];
        for (Record record : records) {
            if (record.amount ${boundary} THRESHOLD) {
                bins[2] += 1;
            } else if (record.amount > ${step}) {
                bins[1] += 1;
            } else {
                bins[0] += 1;
            }
        }
        return bins;
    }

    static Map<String, Long> summarize(List<Record> records, double estimate) {
        Map<String, Long> totals = new TreeMap<>();
        int withheld = 0;
        for (Record record : records) {
            if ("${excluded}".equals(record.status)) {
                withheld += 1;
                continue;
            }
            long adjusted = score(record.amount);
            if (accepts(record.status) && !isMissing(estimate)) {
                adjusted += (long) estimate;
            }
            if (adjusted ${boundary} THRESHOLD) {
                totals.merge(record.status, ${adjusted}, Long::sum);
            }
        }
        totals.put("withheld", (long) withheld);
        long[] bins = distribution(records);
        for (int index = 0; index < bins.length; index++) {
            totals.put("bucket-" + index, bins[index]);
        }
        return totals;
    }

    static String render(Map<String, Long> totals) {
        StringBuilder result = new StringBuilder();
        result.append(REGION).append('/').append(DOMAIN);
        for (Map.Entry<String, Long> entry : totals.entrySet()) {
            result.append(' ').append(entry.getKey()).append('=').append(entry.getValue());
        }
        return result.toString();
    }

    public static void main(String[] args) {
        List<Record> inputs = readRecords();
        double estimate = inputs.isEmpty() ? Double.NaN : inputs.get(0).amount;
        System.out.println(render(summarize(inputs, estimate)));
    }
}`);
  } else {
    add(`const domain = "${domain}";
const region = "${region}";
const minimum = ${limit};

function readRecords() {
  return [
`);
    for (const [id, status, amount] of rows) add(`    {key: ${id}, status: "${status}", amount: ${amount}},`);
    add(`  ];
}

function acceptableBatch(payload) {
`);
    choose(1, 'JS012', '  return typeof payload === "array";', '  return Array.isArray(payload);');
    add(`}

function cutoff(rule) {
`);
    choose(2, 'JS009', '  return (rule?.window).minimum;', '  return rule?.window?.minimum;');
    add(`}

function within(value, low, high) {
`);
    choose(4, 'JS008', '  return low <= value < high;', '  return low <= value && value < high;');
    add(`}

function reconcile(rows, policy) {
  const accepted = [];
  const discarded = [];
  for (const row of rows) {
    if (row.status === policy.excluded) {
      discarded.push(row.key);
    } else if (!within(row.amount, policy.low, policy.high)) {
      discarded.push(row.key);
    } else {
      accepted.push(row);
    }
  }
  return {accepted, discarded};
}

function aggregate(rows, priority, bonus) {
  const totals = new Map();
  for (const row of rows) {
    const current = totals.get(row.status) ?? 0;
    const weight = row.status === priority ? bonus : 0;
    totals.set(row.status, current + ${jsScore} + weight);
  }
  return totals;
}

function distribution(rows) {
  const bins = [0, 0, 0];
  for (const row of rows) {
    if (row.amount ${boundary} minimum) {
      bins[2] += 1;
    } else if (row.amount > ${step}) {
      bins[1] += 1;
    } else {
      bins[0] += 1;
    }
  }
  return bins;
}

function render(totals, discarded, bins) {
  const ordered = [...totals.keys()].sort();
  const details = ordered.map(key => ({key, amount: totals.get(key)}));
  return {domain, region, discarded: discarded.length, details, bins};
}

function main(input, limits) {
  const rows = acceptableBatch(input) ? input : [];
  const policy = {excluded: "${excluded}", low: cutoff(limits) ?? minimum, high: 130};
  const {accepted, discarded} = reconcile(rows, policy);
  const totals = aggregate(accepted, "${priority}", ${step});
  return render(totals, discarded, distribution(accepted));
}

export function report(limits) {
  return main(readRecords(), limits);
}`);
  }
  return {source: lines.join('\n'), expected, lines};
}
