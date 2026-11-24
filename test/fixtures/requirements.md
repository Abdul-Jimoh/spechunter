<!--
SYNTHETIC TEST DATA. These requirements were written for SpecHunter's tests. They describe the planned demo web
shop, which does not exist yet, so nothing here comes from a real system or real production telemetry.
Used with bindings.json and traces.json in this folder by test/fixtures.test.ts.
-->

# Requirements Document: Demo Shop (synthetic fixture)

## Requirements

### Requirement 1: Product page speed

**User Story:** As a shopper, I want product pages to load fast, so that I keep browsing.

#### Acceptance Criteria

1. WHEN a shopper opens the product page, THE system SHALL respond within 2 seconds
2. WHERE catalog search is enabled, THE catalog search SHALL return results within 800 ms

### Requirement 2: Payments

**User Story:** As the shop owner, I want payments to succeed, so that orders are not lost.

#### Acceptance Criteria

1. THE payment gateway SHALL keep the failure rate of payment gateway calls below 1% over any 5-minute window
2. THE card authorization service SHALL keep failed card authorizations below 15% over any 10-minute window
3. IF the payment gateway is unreachable, THEN THE system SHALL tell the shopper quickly

### Requirement 3: Order confirmation

**User Story:** As a shopper, I want an email after I order, so that I know the order went through.

#### Acceptance Criteria

1. WHERE email notifications are enabled, WHEN an order is placed, THE system SHALL send a confirmation email within 30 seconds
2. FOR ALL orders placed in one session, THE system SHALL send exactly one confirmation email per order

### Requirement 4: Shop modes

**User Story:** As the shop owner, I want clear behaviour during maintenance and when gift cards are used, so that shoppers are not confused.

#### Acceptance Criteria

1. WHILE the shop is in maintenance mode, THE system SHALL show a maintenance banner on every page
2. WHEN a shopper applies a gift card, THE system SHALL respond within 1 second
