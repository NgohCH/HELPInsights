# HELPInsights synthetic UI walkthrough

These Chromium captures show the application running against PostgreSQL at commit dc4562a68be8c46c2362abbc57c0eb1c18befdf3. Each workflow used its own synthetic workspace. [Browser and database verification](https://github.com/NgohCH/HELPInsights/actions/runs/46204084547)

## Start from a template

The creator previews the questions and choices on a phone before copying the template into their workspace.

![Event feedback template with a Use this template button](event-feedback-preview.png)

## Check authoring access

This creator previously requested permission to use NPS questions. A delegated reviewer approved the request for seven days. The feature catalogue now shows the approval and its expiry.

![Feature catalogue showing the approved synthetic request](nps-approval.png)

## Answer on a phone

The respondent passes the synthetic eligibility check, chooses an answer and submits. The response form shows the required question without displaying the respondent's identity.

![Mobile workshop feedback form with two options and a submit button](registry-verified-survey.png)

## Read results and export

In this separate survey, five responses survived a PostgreSQL restart. The browser showed five responses for Useful. The end-to-end test downloaded the export and compared its five coded answers with the chart and database count. [Download the synthetic JASP archive](synthetic-jasp.zip)

![Creator workspace showing the workshop results and export control](survey-results.png)
