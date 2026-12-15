import { describe, expect, it } from 'vitest';

import {
  extraTravel,
  incomingTravel,
  missingPairs,
  travelFrom,
} from '../src/shared/eligibility/travel.js';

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

  it('lists area pairs with no drive time that back-to-back visits use', () => {
    const legs = [
      leg('1', 'home-west', 540),
      leg('2', 'home-north', 660),
      leg('3', 'home-west', 780),
      leg('4', 'home-west', 540, 'ben'),
      leg('5', 'home-east', 660, 'ben'),
      leg('6', 'no-area', 780, 'ben'),
      { ...leg('7', 'home-north', 900), caregiverId: null },
    ];
    expect(missingPairs(legs, travel)).toEqual([{ firstAreaId: 'a', secondAreaId: 'c', uses: 2 }]);
  });
});
