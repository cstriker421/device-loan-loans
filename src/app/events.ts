// App layer (the events other services react to, as a port)
// The Notification Service will consume these to email students and the waitlist

export type LoanEvent = Readonly<{
  type: 'loan.collected' | 'loan.returned';
  loanId: string;
  studentId: string;
  modelId: string;
  deviceId: string;
  at: string; // ISO 8601, UTC
}>;

export interface EventPublisher {
  publish(event: LoanEvent): Promise<void>;
}
