import { describe, expect, it } from 'vitest';
import { checkSource } from './languages';

const review = (source: string) => checkSource(source, 'snippet.py', 'python');
const rules = (source: string) => review(source).map(finding => finding.rule_id);

const shop = `import asyncio
import copy
import datetime
from dataclasses import dataclass, field
from typing import List, Dict, Optional

TAX_RATE = 0.08
DISCOUNT_CODES = {"SAVE10": 0.10, "WELCOME20": 0.20}


@dataclass
class Product:
    id: str
    name: str
    price: float
    stock: int
    tags: List[str] = []


@dataclass
class Order:
    order_id: str
    customer_email: str
    items: List[Dict]
    discount_code: Optional[str] = None
    created_at: datetime.datetime = datetime.datetime.now()
    status: str = "PENDING"


class InventoryManager:
    def __init__(self, products: List[Product]):
        self.catalog = {p.id: p for p in products}
        self.audit_log = []

    def reserve_stock(self, product_id: str, quantity: int) -> bool:
        product = self.catalog.get(product_id)
        if product and product.stock >= quantity:
            product.stock -= quantity
            self.audit_log.append(f"Reserved {quantity} of {product.name}")
            return True
        return False

    def bulk_apply_tag(self, product_ids: List[str], tag: str):
        for pid in product_ids:
            if pid in self.catalog:
                self.catalog[pid].tags.append(tag)

    def cleanup_out_of_stock(self):
        for pid, product in self.catalog.items():
            if product.stock == 0:
                del self.catalog[pid]


class OrderProcessor:
    def __init__(self, inventory: InventoryManager):
        self.inventory = inventory
        self.processed_orders = []

    def calculate_total(self, order: Order, extra_fees: list = []) -> float:
        subtotal = 0.0
        for item in order.items:
            product = self.inventory.catalog.get(item["product_id"])
            if product:
                subtotal += product.price * item["qty"]

        if order.discount_code in DISCOUNT_CODES:
            subtotal -= subtotal * DISCOUNT_CODES[order.discount_code]

        extra_fees.append(2.50)  # Service fee
        total = subtotal + (subtotal * TAX_RATE) + sum(extra_fees)
        return round(total, 2)

    async def send_confirmation_email(self, email: str, order_id: str):
        # Simulate network delay
        await asyncio.sleep(0.1)
        print(f"Email sent to {email} for order {order_id}")

    async def process_order(self, order: Order) -> dict:
        reserved_items = []
        for item in order.items:
            success = self.inventory.reserve_stock(item["product_id"], item["qty"])
            if not success:
                # Rollback logic
                for r_item in reserved_items:
                    self.inventory.catalog[r_item["product_id"]].stock += r_item["qty"]
                order.status = "FAILED"
                return {"order_id": order.order_id, "status": order.status, "total": 0.0}
            reserved_items.append(item)

        total = self.calculate_total(order)
        order.status = "COMPLETED"
        self.processed_orders.append(order)

        # Fire and forget email
        self.send_confirmation_email(order.customer_email, order.order_id)

        return {"order_id": order.order_id, "status": order.status, "total": total}


def generate_discount_calculators(rates: List[float]):
    calculators = []
    for rate in rates:
        calculators.append(lambda price: price * (1 - rate))
    return calculators


async def main():
    p1 = Product("P1", "Wireless Mouse", 25.00, 5)
    p2 = Product("P2", "Mechanical Keyboard", 100.00, 2)
    p3 = Product("P3", "USB-C Cable", 10.00, 0)

    inv = InventoryManager([p1, p2, p3])
    inv.bulk_apply_tag(["P1", "P2"], "electronics")

    processor = OrderProcessor(inv)

    order1 = Order("ORD-001", "alice@example.com", [{"product_id": "P1", "qty": 2}], "SAVE10")
    order2 = Order("ORD-002", "bob@example.com", [{"product_id": "P2", "qty": 3}])

    res1 = await processor.process_order(order1)
    res2 = await processor.process_order(order2)

    print("Order 1:", res1)
    print("Order 2:", res2)

    inv.cleanup_out_of_stock()

    calcs = generate_discount_calculators([0.1, 0.2, 0.5])
    print("Discounted prices on $100:", [c(100) for c in calcs])


if __name__ == "__main__":
    asyncio.run(main())`;

describe('Python object and callback behavior', () => {
  it('reports distinct source-backed findings on the full order script', () => {
    const findings = review(shop);
    expect(findings.map(f => [f.rule_id, f.evidence])).toEqual([
      ['PY017', 'tags: List[str] = []'],
      ['PY018', 'created_at: datetime.datetime = datetime.datetime.now()'],
      ['PY009', 'del self.catalog[pid]'],
      ['PY001', 'def calculate_total(self, order: Order, extra_fees: list = []) -> float:'],
      ['PY019', 'self.send_confirmation_email(order.customer_email, order.order_id)'],
      ['PY020', 'calculators.append(lambda price: price * (1 - rate))'],
    ]);
    expect(findings.every(f => f.evidence === shop.split('\n')[f.start_line - 1].trim())).toBe(true);
  });

  it('clears the findings when the whole script is fixed', () => {
    const fixed = shop.replace('tags: List[str] = []', 'tags: List[str] = field(default_factory=list)')
      .replace('= datetime.datetime.now()', '= field(default_factory=datetime.datetime.now)')
      .replace('in self.catalog.items():', 'in list(self.catalog.items()):')
      .replace('extra_fees: list = []', 'extra_fees: Optional[list] = None')
      .replace('extra_fees.append(2.50)', 'extra_fees = [*(extra_fees or []), 2.50]')
      .replace('        self.send_confirmation_email', '        await self.send_confirmation_email')
      .replace('lambda price:', 'lambda price, rate=rate:');
    expect(rules(fixed)).toEqual([]);
  });

  it.each([
    ['import and field aliases', 'import dataclasses as dc\nfrom datetime import date as CalendarDate\n@dc.dataclass()\nclass Entry:\n    values: dict = dc.field(default=dict())\n    recorded: CalendarDate = dc.field(default=CalendarDate.today())', ['PY017', 'PY018']],
    ['mutable field mutated in a method', 'from dataclasses import dataclass\n@dataclass\nclass Entry:\n    log: list = []\n    def add(self, value):\n        self.log.append(value)', ['PY017']],
    ['standalone discarded coroutine', 'async def fetch():\n    pass\ndef start():\n    (fetch())', ['PY019']],
    ['locally defined coroutine', 'def start():\n    async def fetch():\n        pass\n    fetch()', ['PY019']],
    ['discarded coroutine in another branch', 'class Loader:\n    async def fetch(this):\n        pass\n    async def start(this, enabled):\n        if enabled:\n            this.fetch()', ['PY019']],
    ['dictionary of callbacks', 'def build(data):\n    out = {}\n    for label, value in data:\n        out[label] = lambda scale: scale * value\n    return out', ['PY020']],
  ])('recognizes %s', (_label, source, expected) => {
    expect(rules(source)).toEqual(expected);
  });

  it.each([
    ['unrelated decorator', 'from another_module import dataclass\n@dataclass\nclass Entry:\n    log: list = []'],
    ['explicit class variable and factory', 'from dataclasses import dataclass, field\nfrom datetime import datetime as Clock\nfrom typing import ClassVar\n@dataclass\nclass Entry:\n    cache: ClassVar[dict] = {}\n    recorded: Clock = field(default_factory=Clock.now)'],
    ['shadowed clock', 'from dataclasses import dataclass\nfrom datetime import datetime as Clock\nClock = simulated_clock\n@dataclass\nclass Entry:\n    recorded: object = Clock.now()'],
    ['awaited and scheduled calls', 'async def fetch():\n    pass\nasync def start():\n    await fetch()\n    return asyncio.create_task(fetch())'],
    ['coroutine passed to the caller', 'async def fetch():\n    pass\ndef wrap():\n    return fetch()'],
    ['async generator', 'async def records():\n    yield 1\ndef iterate():\n    records()'],
    ['async function shadowed by a parameter', 'async def fetch():\n    pass\ndef start(fetch):\n    fetch()'],
    ['async function shadowed in an enclosing scope', 'async def fetch():\n    pass\ndef launcher(fetch):\n    def start():\n        fetch()\n    start()'],
    ['async function shadowed by an unpacking assignment', 'async def fetch():\n    pass\nfetch, other = replacements\nfetch()'],
    ['method replaced by an instance attribute', 'class Loader:\n    def __init__(self, fetch):\n        self.fetch = fetch\n    async def fetch(self):\n        pass\n    def start(self):\n        self.fetch()'],
    ['call on an unresolved receiver', 'class Loader:\n    async def fetch(self):\n        pass\n    def start(self, other):\n        other.fetch()'],
    ['callback argument with the same name', 'callbacks = []\nfor rate in rates:\n    callbacks.append(lambda rate: rate + 1)'],
    ['callback default captures the current value', 'callbacks = []\nfor rate in rates:\n    callbacks.append(lambda price, current=rate: price * current)'],
    ['keyword label inside a callback', 'callbacks = []\nfor rate in rates:\n    callbacks.append(lambda: calculate(rate=5))'],
    ['immediate callback invocation', 'for rate in rates:\n    print((lambda: rate)())'],
  ])('does not flag %s', (_label, source) => {
    expect(rules(source)).toEqual([]);
  });
});
