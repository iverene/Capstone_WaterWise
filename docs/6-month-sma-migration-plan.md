# WaterWise 6-Month SMA Migration Plan

## Objective

Constrain Gemini, the WaterWise AI forecasting engine, to calculate monthly predictions with a six-month Simple Moving Average (SMA). Only completed monthly consumption records will be supplied. The backend selects and verifies the inputs, validates Gemini's arithmetic and response structure, caches the result, and passes the trusted forecast to Gemini's contextual recommendation flow.

## Final forecasting rules

1. Use only the latest six completed and consecutive months.
2. Exclude the current month while its expected meter readings are incomplete.
3. Do not estimate, annualize, zero-fill, or otherwise substitute an incomplete or missing month.
4. If fewer than six valid completed months are available, do not generate a 6-month SMA forecast.
5. Generate the forecast for the month immediately after the latest completed source month.

Example while November 2026 is incomplete:

```text
Completed inputs: May, June, July, August, September, October 2026
Displayed forecast: November 2026
December forecast: Pending
```

Formula:

```text
November forecast = (May + June + July + August + September + October) / 6
```

The displayed and stored prediction is rounded to the nearest whole cubic meter.

After November becomes complete:

```text
Completed inputs: June, July, August, September, October, November 2026
Displayed forecast: December 2026
```

Formula:

```text
December forecast = (June + July + August + September + October + November) / 6
```

## Forecast and next-cycle statuses

The displayed forecast and the next forecast cycle must be represented separately.

While November is incomplete:

```text
Forecast displayed: November 2026
December forecast status: Pending · 35 of 233 November readings recorded
December's forecast will be generated after November readings are complete.
```

Do not label December as `Preliminary`, because no December numerical forecast exists yet. `Pending` accurately describes its state.

After November is complete and scheduled analysis has run:

```text
Forecast displayed: December 2026
Forecast method: 6-month SMA
Calculated using completed consumption from June-November 2026.
```

## Backend changes

### Prediction service

Update `backend/services/predictionServices.js` to:

- determine the latest completed month instead of the latest month containing any reading;
- select the latest six completed, consecutive monthly totals;
- send the verified six-month inputs and mandatory SMA formula to Gemini;
- validate Gemini's overall and per-purok SMA arithmetic without substituting another forecast;
- return the method, periods used, source period, target period, and next-cycle status;
- leave yearly forecasting unchanged until it has a separately approved method.

Example stored monthly result:

```json
{
  "predictedConsumption": 3415,
  "method": "6-month-sma",
  "periodsUsed": [
    "2026-05",
    "2026-06",
    "2026-07",
    "2026-08",
    "2026-09",
    "2026-10"
  ],
  "sourcePeriod": "2026-10",
  "targetPeriod": "2026-11",
  "targetLabel": "November 2026",
  "nextTargetPeriod": "2026-12",
  "nextForecastStatus": "pending",
  "readingCoverage": {
    "period": "2026-11",
    "recorded": 35,
    "expected": 233,
    "complete": false
  }
}
```

### Prediction model

Update `backend/models/predictionModels.js` to:

- retrieve reading coverage for candidate source months;
- determine the latest month whose expected active residents all have readings;
- expose pending coverage for the month after the latest completed source month;
- continue excluding inactive or disconnected residents from expected coverage;
- avoid treating missing consumption as zero.

### Recommendation service

Update `backend/services/recommendationServices.js` so recommendations receive:

- the trusted SMA forecast;
- the exact six periods used;
- the historical baseline calculated from every completed monthly record, not only the six SMA inputs;
- the numerical difference between the all-history average and the six-month SMA forecast;
- the displayed forecast target;
- current reading coverage and the pending next target;
- historical and scheduled event context.

Gemini calculates the SMA forecast and then generates operational explanations and recommended actions. The backend must reject responses that change the supplied periods, apply another method, or return incorrect arithmetic.

## Frontend changes

Update `frontend/src/pages/analyticsDashboard.jsx` and the monthly forecast cards and charts to display:

- the forecast target month;
- the six completed months used;
- the next target's `Pending` status and reading coverage;
- an insufficient-history notice when fewer than six completed months are available.

The chart must continue to plot the displayed forecast after the latest completed historical month. Partial current-month consumption must not appear as an SMA input.

## Cache behavior

Introduce a new prediction cache/source version such as `prediction-sma-v1` so old Gemini-generated monthly forecasts are not reused.

- Partial readings may update the next-cycle coverage notice.
- Partial readings must not change the current SMA value.
- Completion of the current month must advance the source and target periods and generate the next SMA forecast.

## Generation trigger

- Primary trigger: save the final expected reading that completes the current monthly cycle.
- Partial readings update coverage only and do not regenerate the cached SMA forecast.
- Relevant event creation, editing, or deletion refreshes contextual recommendations.
- Recovery trigger: one daily check at 12:15 AM Asia/Manila generates only missing or outdated analysis.
- Existing cache and source signatures prevent duplicate Gemini generation.

## Validation scenarios

Add tests for:

1. November incomplete: May-October produce the November forecast; December is pending.
2. November complete: June-November produce the December forecast.
3. Fewer than six completed months: no SMA forecast is generated.
4. A missing month in the six-month window: no zero-fill and no invalid SMA.
5. Overall and per-purok calculations use the correct six values.
6. Inactive and disconnected residents do not block period completion.
7. A resident created after a source period is not incorrectly expected in that period.
8. Cached Gemini monthly forecasts are invalidated after deployment.

## Expected files to change

- `backend/services/predictionServices.js`
- `backend/models/predictionModels.js`
- `backend/services/recommendationServices.js`
- `frontend/src/pages/analyticsDashboard.jsx`
- monthly and per-purok forecast cards/charts
- backend prediction tests

No database migration is expected because the additional method and status information can remain inside the existing prediction JSON payload.
