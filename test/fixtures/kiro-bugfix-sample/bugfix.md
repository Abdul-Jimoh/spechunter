# Bugfix Requirements Document

## Introduction

`cartTotal` is meant to return the cart total in cents: the sum of `priceCents * quantity` over every item in the cart. It leaves the first item out of that sum. A one-item cart totals 0 instead of the item's price, and every larger cart is undercharged by exactly the first item's line total. Any checkout or display that relies on `cartTotal` shows the wrong amount.

Bug condition: the cart has at least one item and the first item's line total (`priceCents * quantity`) is non-zero. For those carts, the current result is lower than the correct total by exactly that line total. For all other carts (empty carts, or carts whose first line total is 0), the current result is already correct and must not change.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the cart contains exactly one item with a non-zero line total THEN the system returns 0 instead of that item's `priceCents * quantity`

1.2 WHEN the cart contains two or more items and the first item has a non-zero line total THEN the system returns the sum of the line totals of the second and later items only, omitting the first item's line total

### Expected Behavior (Correct)

2.1 WHEN the cart contains exactly one item with a non-zero line total THEN the system SHALL return that item's `priceCents * quantity`

2.2 WHEN the cart contains two or more items and the first item has a non-zero line total THEN the system SHALL return the sum of `priceCents * quantity` over every item, including the first

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the cart is empty THEN the system SHALL CONTINUE TO return 0

3.2 WHEN the cart's first item has a line total of 0 (its `priceCents` or `quantity` is 0) THEN the system SHALL CONTINUE TO return the sum of the line totals of the remaining items

3.3 WHEN the cart contains two or more items THEN the system SHALL CONTINUE TO include the line total of every item after the first in the result

3.4 WHEN `cartTotal` returns a value THEN the system SHALL CONTINUE TO express it as a number of cents, with the same `cartTotal(items)` signature and the same `module.exports = { cartTotal }` export
