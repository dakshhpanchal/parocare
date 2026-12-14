import { describe, expect, it } from 'vitest';

import { extraTravel, incomingTravel, travelFrom } from '../src/shared/eligibility/travel.js';

const travel = travelFrom({
  normalMinutes: 15,
  areas: [
    { id: 'a', name: 'West' },
    { id: 'b', name: 'East' },
    { id: 'c', name: 'North' },
  ],
  pairs: [{ firstAreaId: 'a', secondAreaId: 'b', minutes: 40 }],
  locationAreas: new Map([
    ['home-west', 'a'],
    ['home-east', 'b'],
    ['home-north', 'c'],
    ['no-area', null],
    ['removed', 'gone'],
  ]),
});

const leg = (visitId: string, locationId: string, startMinute: number, caregiverId = 'asha') => ({
  visitId,
  caregiverId,
  date: '2026-01-12',
  startMinute,
  locationId,
});

describe('travel', () => {
  it('reads travel both ways, and normal travel inside one area', () => {
    expect(travel.between('a', 'b')).toBe(40);
    expect(travel.between('b', 'a')).toBe(40);
    expect(travel.between('a', 'a')).toBe(15);
    expect(travel.between('a', 'c')).toBeNull();
    expect(travel.between(null, 'a')).toBeNull();
    expect(travel.areaOf('removed')).toBeNull();
    expect(travel.areaName('b')).toBe('East');
  });

  it('counts travel into each visit from the previous one that day, not from home', () => {
    const legs = incomingTravel(
      [
        leg('third', 'home-north', 900),
        leg('first', 'home-west', 540),
        leg('second', 'home-east', 660),
        leg('other', 'home-east', 600, 'ben'),
      ],
      travel,
    );
    expect(Object.fromEntries(legs)).toEqual({ second: 40, third: null });
  });

  it('bills only what goes past normal travel', () => {
    expect(extraTravel(40, travel)).toBe(25);
    expect(extraTravel(10, travel)).toBe(0);
    expect(extraTravel(null, travel)).toBe(0);
  });
});
